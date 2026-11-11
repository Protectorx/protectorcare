-- Help assistant "Talk to a person" + the PRTCAS support inbox (20261028190000_help_handover). Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Pins:
--   D1 a person with no organisation (a plan manager: a member of an active plan-management firm) hands a
--      conversation to ProtectorCare: a PS- request with
--      the transcript built from the stored turns, the question and message redacted, PRTCAS operators
--      notified; a conversation is handed over once
--   D2 a worker goes to their own organisation (helpdesk_raise, 'managers' route without the module, category
--      technical, managers notified); an organisation manager goes to ProtectorCare
--   D3 the operator's reply reaches the requester (help_conversation_get, "replied" in mine, a notification
--      that reopens the conversation); internal notes never do; the requester's reply is redacted and
--      reopens a resolved request; closed is final; the sidebar badge counts questions waiting on PRTCAS
--   D4 only PRTCAS operators work the inbox; nobody hands over or replies on someone else's conversation
--   D5 nobody reads the tables directly; auditors can't hand over; anon can't execute the RPCs; internal
--      helpers aren't callable; both tables carry the auditor write block

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_t uuid; v_pme uuid;
  v_op uuid := gen_random_uuid(); v_pm uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid();
  v_w uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_conv uuid; v_conv2 uuid; v_ref text; v_ticket uuid; v_j jsonb; v_q jsonb; v_title text; v_desc text;
  fails text := '';
begin
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || substr(md5(random()::text), 1, 8), 'enterprise', true) returning id into v_plat;
  end if;
  insert into public.tenants (name, slug, plan) values ('HHO', 'hho-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  delete from public.tenant_modules where tenant_id = v_t and module_id = 'helpdesk';
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hho-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_op, v_pm, v_mgr, v_w, v_aud]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_op, v_plat, 'HHO Operator'), (v_pm, null, 'HHO Planner'), (v_mgr, v_t, 'HHO Manager'), (v_w, v_t, 'HHO Worker'), (v_aud, v_t, 'HHO Auditor')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_op, 'platform_admin'), (v_mgr, 'manager'), (v_w, 'employee'), (v_aud, 'auditor') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w, 'HHO Worker', true);
  -- the plan manager's firm (since 20261029140000 a help persona needs one; a claim alone is refused)
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HHO Plans', 'active') returning id into v_pme;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_pme, v_pm, 'owner', true);

  perform set_config('role', 'authenticated', true);

  -- D1: a plan manager (no organisation) → ProtectorCare
  perform set_config('request.jwt.claims', json_build_object('sub', v_pm, 'role', 'authenticated')::text, true);
  if public.help_handover_route()->>'to' is distinct from 'protectorcare' then fails := fails || coalesce('[D1 route for a plan manager] ', '[help_handover_regression.sql:49 failure (message had a NULL part)]'); end if;
  v_conv := public.help_conversation_start('plan_manager', 'how do I export claims for jane@example.com');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I export claims for jane@example.com');
  perform public.help_conversation_add_turn(v_conv, 'none', 'No guide matched');
  v_j := public.help_handover(v_conv, 'call me on 0412 345 678');
  v_ref := v_j->>'ref';
  if v_j->>'to' is distinct from 'protectorcare' or coalesce(v_ref, '') !~ '^PS-[0-9]{6}$' then fails := fails || coalesce('[D1 handover ' || v_j::text || '] ', '[help_handover_regression.sql:55 failure (message had a NULL part)]'); end if;
  begin
    perform public.help_handover(v_conv, null);
    fails := fails || coalesce('[D1 handed over twice] ', '[help_handover_regression.sql:58 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_with_a_person' then fails := fails || coalesce('[D1b unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:59 failure (message had a NULL part)]'); end if; end;
  v_j := public.help_conversation_get(v_conv);
  if v_j->'handover'->>'ref' is distinct from v_ref or coalesce((v_j->'handover'->>'replied')::boolean, true) then
    fails := fails || coalesce('[D1 conversation handover ' || coalesce(v_j->>'handover', 'null') || '] ', '[help_handover_regression.sql:62 failure (message had a NULL part)]');
  end if;

  -- D2: a worker → their own organisation (no Helpdesk module → its managers); a manager → ProtectorCare
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'managers' then fails := fails || coalesce('[D2 worker route ' || v_j::text || '] ', '[help_handover_regression.sql:68 failure (message had a NULL part)]'); end if;
  v_conv2 := public.help_conversation_start('worker', 'how do I swap a shift');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'how do I swap a shift');
  v_j := public.help_handover(v_conv2, null);
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'managers' or coalesce(v_j->>'ref', '') !~ '^HD-' then
    fails := fails || coalesce('[D2 worker handover ' || v_j::text || '] ', '[help_handover_regression.sql:73 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.help_handover_route()->>'to' is distinct from 'protectorcare' then fails := fails || coalesce('[D2 route for a manager] ', '[help_handover_regression.sql:76 failure (message had a NULL part)]'); end if;

  -- D4 (part): a manager who isn't a PRTCAS operator can't work the inbox
  begin
    perform public.platform_support_queue('active');
    fails := fails || coalesce('[D4 a tenant manager read the support inbox] ', '[help_handover_regression.sql:81 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[D4 unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:82 failure (message had a NULL part)]'); end if; end;

  -- D3: the operator sees it, answers it; the requester sees the answer
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  v_q := public.platform_support_queue('active');
  select (t->>'id')::uuid, t->>'description' into v_ticket, v_desc
    from jsonb_array_elements(v_q->'tickets') t where t->>'ref' = v_ref and (t->>'awaiting_reply')::boolean;
  if v_ticket is null then fails := fails || coalesce('[D3 not in the queue as waiting] ', '[help_handover_regression.sql:89 failure (message had a NULL part)]'); end if;
  if coalesce((public.admin_nav_badges()->>'support_inbox')::int, 0) < 1 then fails := fails || coalesce('[D3 no sidebar badge] ', '[help_handover_regression.sql:90 failure (message had a NULL part)]'); end if;
  if v_desc ~ 'jane@example\.com|0412' then fails := fails || coalesce('[D1 not redacted] ', '[help_handover_regression.sql:91 failure (message had a NULL part)]'); end if;
  if coalesce(v_desc, '') !~ 'Asked: how do I export claims' or v_desc !~ 'No answer found' or v_desc !~ 'Message: call me on \[number\]' then
    fails := fails || coalesce('[D1 transcript: ' || coalesce(v_desc, 'null') || '] ', '[help_handover_regression.sql:93 failure (message had a NULL part)]');
  end if;
  perform public.platform_support_post(v_ticket, 'Checked their plan', true);
  perform public.platform_support_post(v_ticket, 'Use Claims, then Export.', false);

  perform set_config('request.jwt.claims', json_build_object('sub', v_pm, 'role', 'authenticated')::text, true);
  v_j := public.help_conversation_get(v_conv)->'handover';
  if jsonb_array_length(coalesce(v_j->'messages', '[]'::jsonb)) <> 1 or v_j->'messages'->0->>'body' is distinct from 'Use Claims, then Export.'
     or v_j->'messages'->0->>'from' is distinct from 'person' then
    fails := fails || coalesce('[D3 requester sees ' || coalesce(v_j->>'messages', 'null') || '] ', '[help_handover_regression.sql:102 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from jsonb_array_elements(public.help_conversations_mine(30)) c
                  where c->>'id' = v_conv::text and (c->'handover'->>'replied')::boolean) then
    fails := fails || coalesce('[D3 "replied" missing from mine] ', '[help_handover_regression.sql:106 failure (message had a NULL part)]');
  end if;
  perform public.help_handover_reply(v_conv, 'Thanks, email me at pat@example.com');

  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.platform_support_set_status(v_ticket, 'resolved');
  perform set_config('request.jwt.claims', json_build_object('sub', v_pm, 'role', 'authenticated')::text, true);
  if not coalesce((public.help_handover_reply(v_conv, 'Still stuck')->>'reopened')::boolean, false) then fails := fails || coalesce('[D3 reply did not reopen] ', '[help_handover_regression.sql:113 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.platform_support_set_status(v_ticket, 'closed');
  begin
    perform public.platform_support_set_status(v_ticket, 'open');
    fails := fails || coalesce('[D3 a closed request reopened] ', '[help_handover_regression.sql:118 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || coalesce('[D3b unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:119 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pm, 'role', 'authenticated')::text, true);
  begin
    perform public.help_handover_reply(v_conv, 'again');
    fails := fails || coalesce('[D3 replied on a closed request] ', '[help_handover_regression.sql:123 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || coalesce('[D3c unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:124 failure (message had a NULL part)]'); end if; end;

  -- D4: someone else's conversation
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  begin
    perform public.help_handover_reply(v_conv, 'sneaky');
    fails := fails || coalesce('[D4 replied on someone else''s conversation] ', '[help_handover_regression.sql:130 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[D4b unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:131 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.help_handover(v_conv, 'sneaky');
    fails := fails || coalesce('[D4 handed over someone else''s conversation] ', '[help_handover_regression.sql:134 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[D4c unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:135 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.platform_support_post(v_ticket, 'x', false);
    fails := fails || coalesce('[D4 a worker posted in the support inbox] ', '[help_handover_regression.sql:138 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[D4d unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:139 failure (message had a NULL part)]'); end if; end;

  -- D5
  begin
    perform count(*) from public.platform_support_tickets;
    fails := fails || coalesce('[D5 direct read of platform_support_tickets] ', '[help_handover_regression.sql:144 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.platform_support_messages;
    fails := fails || coalesce('[D5 direct read of platform_support_messages] ', '[help_handover_regression.sql:148 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.help_handover_route();
    fails := fails || coalesce('[D5 an auditor reached the hand-over] ', '[help_handover_regression.sql:153 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D5b unexpected: ' || sqlerrm || '] ', '[help_handover_regression.sql:154 failure (message had a NULL part)]'); end if; end;

  reset role;

  -- D2 / D3: what landed where
  if not exists (select 1 from public.helpdesk_tickets h join public.help_conversations c on c.helpdesk_ticket_id = h.id
                  where c.id = v_conv2 and h.category = 'technical' and h.routed_to = 'managers' and h.requester_user_id = v_w) then
    fails := fails || coalesce('[D2 no helpdesk request for the worker] ', '[help_handover_regression.sql:161 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_mgr and link like '/support-requests?ticket=%') then
    fails := fails || coalesce('[D2 the worker''s managers were not notified] ', '[help_handover_regression.sql:164 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_op and link = '/admin/support-inbox?ticket=' || v_ticket::text) then
    fails := fails || coalesce('[D1 PRTCAS operator not notified] ', '[help_handover_regression.sql:167 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_pm and link = '/entity?help=' || v_conv::text) then
    fails := fails || coalesce('[D3 requester not notified] ', '[help_handover_regression.sql:170 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.platform_support_messages where ticket_id = v_ticket and body ~ 'pat@example\.com') then
    fails := fails || coalesce('[D3 requester reply not redacted] ', '[help_handover_regression.sql:173 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.help_handover(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.help_handover_reply(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.help_handover_route()', 'execute')
     or has_function_privilege('anon', 'public.platform_support_queue(text)', 'execute')
     or has_function_privilege('anon', 'public.platform_support_post(uuid,text,boolean)', 'execute')
     or has_function_privilege('anon', 'public.platform_support_set_status(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_transcript(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_handover_route()', 'execute') then
    fails := fails || coalesce('[D5 a hand-over function is executable by the wrong role] ', '[help_handover_regression.sql:183 failure (message had a NULL part)]');
  end if;
  foreach v_title in array array['platform_support_tickets', 'platform_support_messages'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || v_title)::regclass and tgname = 'trg_auditor_read_only')
       and not exists (select 1 from pg_policies where tablename = v_title and policyname like 'auditor_no_%') then
      fails := fails || coalesce('[D5 no auditor write block on ' || v_title || '] ', '[help_handover_regression.sql:188 failure (message had a NULL part)]');
    end if;
  end loop;

  if fails is distinct from '' then raise exception 'help hand-over regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'help hand-over regression: PASS (D1-D5)';
end $$;

rollback;
