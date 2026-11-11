-- Laya decisions (20261019150000_laya_decisions.sql). Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   A  agents: the CHECK now allows 'laya'; a laya agent's allowed_actions are pinned to Laya's own
--      events + three suggestion types whoever writes them, so validate_agent_scope (unchanged) refuses
--      "compliance_verified"; other agent types keep their scope; unknown types still refused
--   S  settings: off by default; only company / platform admins of the tenant change them (managers
--      read, auditors and other tenants see nothing); enabling needs the AI Assistant module; thresholds
--      and features are validated; every change is audited; the "agent events" switch is refused (nothing
--      emits its events yet), creates no laya agent, and any laya agent a manager inserted is paused
--   E  enqueue: nothing is queued for a tenant with Laya off, a feature off, or the AI module off, or for
--      staff chat messages / non-shift notes / compliments / documents without a file; a queued row is
--      an honest error when the database cannot reach laya-engine, and a pg_net request when it can;
--      a failure to queue never blocks the source write
--   J  job input: the text, the names to redact and the context (current helpdesk priority/category,
--      incident already lodged for the shift, filed document type) are loaded server-side
--   C  complete: done / error recorded once; flags audited; Suggest mode notifies managers for
--      safety-type flags, Shadow mode never does; NOTHING about the source record changes (priority,
--      chat status, document verification); service-only functions refuse signed-in callers
--   R  review: staff of the tenant record accepted / overridden / dismissed (audited) on completed
--      decisions only; other tenants, auditors and workers can't read or review; no direct writes
--   Q  queue + log; AG agent input; V hygiene (search_path pinned, writers VOLATILE, RLS on, auditor
--      write block, anon can't execute, defaults match the TypeScript mirror and sit above no-signal)
--   Review fixes (PR #58):
--   CF a confidential complaint, its excerpt, its decision row and its alert are for company / platform
--      admins only (the feedback_submissions_read rule); a manager sees non-confidential feedback only
--   RL hourly caps: a tenant over 600 dispatched checks, or anonymous feedback over 30, is recorded as
--      laya_rate_limited and not sent; a signed-in participant's complaint is not held by the anon cap
--   CH family chat: a repeat flag in the same chat does not notify again while the first alert is open
--      (under an hour); a new flag type does; reviewed messages are not re-assessed; after an hour or a
--      review a new flag notifies
--   HA laya_apply_helpdesk_suggestion: raise-only against the ticket as it is NOW (a stale "high" on an
--      "urgent" ticket is refused and nothing changes), applies through helpdesk_update, records the
--      verdict once; other tenants and auditors refused
--   FL laya_check_failures: failed and lost checks behind the review queue are counted with the latest
--      reason (laya_disabled / no_text are not failures; confidential ones only for admins)
--   J3b a client note's author is found by auth user id (employee or profile) for name minimisation

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid;
  v_admin uuid; v_mgr uuid; v_aud uuid; v_mgr_b uuid; v_wk uuid;
  v_e1 uuid; v_c uuid; v_cb uuid;
  v_sess uuid; v_sess_b uuid; v_msg uuid; v_msg2 uuid; v_t uuid; v_t2 uuid; v_note uuid; v_note2 uuid; v_note3 uuid;
  v_fb uuid; v_doc uuid; v_shift uuid; v_comm uuid; v_agent uuid; v_agent2 uuid;
  v_d uuid; v_d2 uuid; v_j jsonb; v_n int; v_n2 int; v_s text; v_b2 boolean;
  v_note4 uuid; v_note5 uuid; v_fbc uuid; v_fbn uuid; v_sess2 uuid; v_m uuid; v_t3 uuid; v_t4 uuid;
  v_x uuid; v_y uuid; v_z uuid; v_d3 uuid; v_dd uuid[] := '{}';
  fails text := '';
  -- helper: the decision row for a source
  v_row public.laya_decisions;
begin
  -- ── seed ─────────────────────────────────────────────────────────────────────────────────────
  insert into public.tenants (name, slug, plan) values ('Laya A', 'laya-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('Laya B', 'laya-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_b;
  delete from public.tenant_modules where tenant_id in (v_a, v_b) and module_id = 'ai';
  v_admin := gen_random_uuid(); v_mgr := gen_random_uuid(); v_aud := gen_random_uuid(); v_mgr_b := gen_random_uuid(); v_wk := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'laya-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_aud, v_mgr_b, v_wk]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'Laya Admin'), (v_mgr, v_a, 'Laya Manager'), (v_aud, v_a, 'Laya Auditor'), (v_mgr_b, v_b, 'Laya Manager B'), (v_wk, v_a, 'Wendy Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_wk, 'employee')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_wk, 'Wendy Worker', true) returning id into v_e1;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'Rosa Participant', 'ndis', 'active') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status) values (v_b, 'Other Tenant Client', 'ndis', 'active') returning id into v_cb;

  -- ============================================================================================
  -- A: agents
  -- ============================================================================================
  insert into public.agents (tenant_id, name, type, allowed_actions) values (v_a, 'Laya probe', 'laya', '["*"]'::jsonb) returning id into v_agent;
  select allowed_actions into v_j from public.agents where id = v_agent;
  if v_j is distinct from public._laya_agent_allowed_actions() then fails := fails || coalesce('[A1 laya agent scope not pinned: ' || coalesce(v_j::text, 'null') || '] ', '[laya_decisions_regression.sql:80 failure (message had a NULL part)]'); end if;
  if coalesce((public.validate_agent_scope(v_agent, 'compliance_verified', null)->>'allowed')::boolean, false) then fails := fails || coalesce('[A2 laya agent may record compliance_verified] ', '[laya_decisions_regression.sql:81 failure (message had a NULL part)]'); end if;
  if coalesce((public.validate_agent_scope(v_agent, 'document_verified', 'document')->>'allowed')::boolean, false) then fails := fails || coalesce('[A2b laya agent may record document_verified] ', '[laya_decisions_regression.sql:82 failure (message had a NULL part)]'); end if;
  if not coalesce((public.validate_agent_scope(v_agent, 'laya_incident_review', null)->>'allowed')::boolean, false) then fails := fails || coalesce('[A2c laya suggestion refused] ', '[laya_decisions_regression.sql:83 failure (message had a NULL part)]'); end if;
  if not coalesce((public.validate_agent_scope(v_agent, 'event:communication_received', null)->>'allowed')::boolean, false) then fails := fails || coalesce('[A2d laya event refused] ', '[laya_decisions_regression.sql:84 failure (message had a NULL part)]'); end if;
  update public.agents set allowed_actions = '["*"]'::jsonb where id = v_agent;
  select allowed_actions into v_j from public.agents where id = v_agent;
  if v_j is distinct from public._laya_agent_allowed_actions() then fails := fails || coalesce('[A3 laya agent scope widened by update] ', '[laya_decisions_regression.sql:87 failure (message had a NULL part)]'); end if;
  insert into public.agents (tenant_id, name, type) values (v_a, 'Support', 'support') returning id into v_agent2;
  select allowed_actions into v_j from public.agents where id = v_agent2;
  if v_j is distinct from '["*"]'::jsonb then fails := fails || coalesce('[A4 support agent scope changed] ', '[laya_decisions_regression.sql:90 failure (message had a NULL part)]'); end if;
  begin
    insert into public.agents (tenant_id, name, type) values (v_a, 'Bogus', 'bogus');
    fails := fails || coalesce('[A5 unknown agent type accepted] ', '[laya_decisions_regression.sql:93 failure (message had a NULL part)]');
  exception when check_violation then null; end;
  delete from public.agents where id in (v_agent, v_agent2);

  -- ============================================================================================
  -- S: settings
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.laya_settings_get();
  if (v_j->>'enabled')::boolean or v_j->>'mode' is distinct from 'shadow' then fails := fails || coalesce('[S1 not off/shadow by default: ' || v_j::text || '] ', '[laya_decisions_regression.sql:103 failure (message had a NULL part)]'); end if;
  if (v_j->'features'->>'helpdesk')::boolean or (v_j->'features'->>'family_chat')::boolean then fails := fails || coalesce('[S1b a feature is on by default] ', '[laya_decisions_regression.sql:104 failure (message had a NULL part)]'); end if;
  if v_j->'thresholds' is distinct from public._laya_default_thresholds() then fails := fails || coalesce('[S1c thresholds not defaults] ', '[laya_decisions_regression.sql:105 failure (message had a NULL part)]'); end if;
  if (v_j->>'ai_module_enabled')::boolean or not coalesce((v_j->>'can_manage')::boolean, false) then fails := fails || coalesce('[S1d ai/can_manage wrong] ', '[laya_decisions_regression.sql:106 failure (message had a NULL part)]'); end if;
  begin
    perform public.laya_update_settings(true, 'shadow', '{"helpdesk": true}'::jsonb, '{}'::jsonb);
    fails := fails || coalesce('[S2 enabled with the AI module off] ', '[laya_decisions_regression.sql:109 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ai_module_off' then fails := fails || coalesce('[S2 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:110 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.laya_update_settings(false, 'shadow', '{}'::jsonb, '{}'::jsonb);
    fails := fails || coalesce('[S3 manager changed settings] ', '[laya_decisions_regression.sql:114 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S3 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:115 failure (message had a NULL part)]'); end if; end;
  if (public.laya_settings_get()->>'can_manage')::boolean then fails := fails || coalesce('[S3b manager can_manage] ', '[laya_decisions_regression.sql:116 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.laya_settings_get();
    fails := fails || coalesce('[S4 auditor read settings] ', '[laya_decisions_regression.sql:120 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S4 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:121 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.laya_settings (tenant_id, enabled) values (v_a, true);
    fails := fails || coalesce('[S4b direct settings insert allowed] ', '[laya_decisions_regression.sql:124 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'ai', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin perform public.laya_update_settings(true, 'shadow', '{}'::jsonb, '{"urgent": 0.99}'::jsonb); fails := fails || coalesce('[S6 threshold 0.99 accepted] ', '[laya_decisions_regression.sql:133 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_threshold' then fails := fails || coalesce('[S6 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:134 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_update_settings(true, 'shadow', '{}'::jsonb, '{"urgent": "0.5"}'::jsonb); fails := fails || coalesce('[S6b string threshold accepted] ', '[laya_decisions_regression.sql:135 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_threshold' then fails := fails || coalesce('[S6b unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:136 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_update_settings(true, 'shadow', '{}'::jsonb, '{"bogus": 0.5}'::jsonb); fails := fails || coalesce('[S6c unknown threshold accepted] ', '[laya_decisions_regression.sql:137 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'unknown_threshold' then fails := fails || coalesce('[S6c unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:138 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_update_settings(true, 'shadow', '{"bogus": true}'::jsonb, '{}'::jsonb); fails := fails || coalesce('[S6d unknown feature accepted] ', '[laya_decisions_regression.sql:139 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'unknown_feature' then fails := fails || coalesce('[S6d unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:140 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_update_settings(true, 'shadow', '{"helpdesk": "yes"}'::jsonb, '{}'::jsonb); fails := fails || coalesce('[S6e non-boolean feature accepted] ', '[laya_decisions_regression.sql:141 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_features' then fails := fails || coalesce('[S6e unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:142 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_update_settings(true, 'auto', '{}'::jsonb, '{}'::jsonb); fails := fails || coalesce('[S6f mode auto accepted] ', '[laya_decisions_regression.sql:143 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_mode' then fails := fails || coalesce('[S6f unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:144 failure (message had a NULL part)]'); end if; end;
  -- S7a "agent events" is not wired (nothing emits its events): switching it on is refused, nothing saved
  begin
    perform public.laya_update_settings(true, 'shadow',
      '{"family_chat": true, "helpdesk": true, "care_note": true, "feedback": true, "document": true, "agent_events": true}'::jsonb,
      '{"incident": 0.3}'::jsonb);
    fails := fails || coalesce('[S7a agent events switched on] ', '[laya_decisions_regression.sql:150 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'feature_not_available' then fails := fails || coalesce('[S7a unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:151 failure (message had a NULL part)]'); end if; end;
  v_j := public.laya_update_settings(true, 'shadow',
           '{"family_chat": true, "helpdesk": true, "care_note": true, "feedback": true, "document": true, "agent_events": false}'::jsonb,
           '{"incident": 0.3}'::jsonb);
  if not coalesce((v_j->>'enabled')::boolean, false) or (v_j->'thresholds'->>'incident')::numeric is distinct from 0.3 or (v_j->'thresholds'->>'urgent')::numeric is distinct from 0.5 then
    fails := fails || coalesce('[S7 settings not saved: ' || v_j::text || '] ', '[laya_decisions_regression.sql:156 failure (message had a NULL part)]');
  end if;
  if (v_j->'features'->>'agent_events')::boolean then fails := fails || coalesce('[S7b agent events on] ', '[laya_decisions_regression.sql:158 failure (message had a NULL part)]'); end if;
  if coalesce(v_j->'agent', 'null'::jsonb) <> 'null'::jsonb then fails := fails || coalesce('[S7b2 a laya agent was created: ' || (v_j->'agent')::text || '] ', '[laya_decisions_regression.sql:159 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  select count(*) into v_n from public.agents where tenant_id = v_a and type = 'laya';
  if v_n <> 0 then fails := fails || coalesce('[S7c laya agent created by settings: ' || v_n || '] ', '[laya_decisions_regression.sql:163 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and action = 'laya_settings_updated' and user_id = v_admin;
  if v_n <> 1 then fails := fails || coalesce('[S7d settings change not audited (or the refused one was): ' || v_n || '] ', '[laya_decisions_regression.sql:165 failure (message had a NULL part)]'); end if;
  -- S8 a laya agent a manager inserted by hand (agents RLS allows it) is paused by the next save
  insert into public.agents (tenant_id, name, type, status) values (v_a, 'Hand-made Laya', 'laya', 'active');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.laya_update_settings(true, 'shadow',
           '{"family_chat": true, "helpdesk": true, "care_note": true, "feedback": true, "document": true}'::jsonb, '{"incident": 0.3}'::jsonb);
  if v_j->'agent'->>'status' is distinct from 'paused' then fails := fails || coalesce('[S8 hand-made laya agent not paused] ', '[laya_decisions_regression.sql:172 failure (message had a NULL part)]'); end if;
  -- other tenant's manager: no row of tenant A visible
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.laya_settings;
  if v_n <> 0 then fails := fails || coalesce('[S9 other tenant reads A''s settings] ', '[laya_decisions_regression.sql:176 failure (message had a NULL part)]'); end if;
  if (public.laya_settings_get()->>'enabled')::boolean then fails := fails || coalesce('[S9b tenant B shows enabled] ', '[laya_decisions_regression.sql:177 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- E: enqueue
  -- ============================================================================================
  delete from vault.secrets where name in ('supabase_url', 'service_role_key');
  insert into public.chat_sessions (tenant_id, visitor_name, status) values (v_a, 'Fiona Family', 'waiting') returning id into v_sess;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body) values (v_sess, v_a, 'staff', 'Hello, how can we help?');
  select count(*) into v_n from public.laya_decisions where context_id = v_sess;
  if v_n <> 0 then fails := fails || coalesce('[E1 staff chat message queued] ', '[laya_decisions_regression.sql:188 failure (message had a NULL part)]'); end if;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body)
  values (v_sess, v_a, 'family', 'Mum fell this morning and is in pain, please call me on 0412 345 678') returning id into v_msg;
  select * into v_row from public.laya_decisions where source_table = 'chat_messages' and source_id = v_msg;
  if v_row.id is null then fails := fails || coalesce('[E1b family message not queued] ', '[laya_decisions_regression.sql:192 failure (message had a NULL part)]');
  elsif v_row.status is distinct from 'error' or v_row.error_code is distinct from 'dispatch_not_configured' then
    fails := fails || coalesce('[E1c unreachable laya-engine not an honest error: ' || v_row.status || '/' || coalesce(v_row.error_code, 'null') || '] ', '[laya_decisions_regression.sql:194 failure (message had a NULL part)]');
  elsif v_row.feature is distinct from 'family_chat' or v_row.schema_name is distinct from 'triage' or v_row.context_id is distinct from v_sess or v_row.mode is distinct from 'shadow' then
    fails := fails || coalesce('[E1d wrong decision fields] ', '[laya_decisions_regression.sql:196 failure (message had a NULL part)]');
  end if;
  insert into public.chat_sessions (tenant_id, visitor_name, status) values (v_b, 'Other Family', 'waiting') returning id into v_sess_b;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body) values (v_sess_b, v_b, 'family', 'Something urgent happened');
  select count(*) into v_n from public.laya_decisions where tenant_id = v_b;
  if v_n <> 0 then fails := fails || coalesce('[E2 tenant with Laya off queued a decision] ', '[laya_decisions_regression.sql:201 failure (message had a NULL part)]'); end if;

  perform vault.create_secret('http://127.0.0.1:54321', 'supabase_url');
  perform vault.create_secret('laya-regression-service-key', 'service_role_key');
  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind, requester_name, client_id)
  values (v_a, 'Invoice wrong', 'Rosa Participant was charged twice. Call fiona@example.test', 'general', 'medium', 'family', 'Fiona Family', v_c)
  returning id into v_t;
  select * into v_row from public.laya_decisions where source_table = 'helpdesk_tickets' and source_id = v_t;
  if v_row.id is null or v_row.status is distinct from 'pending' or v_row.net_request_id is null then
    fails := fails || coalesce('[E3 configured dispatch not a pending pg_net request: ' || coalesce(v_row.status, 'none') || '] ', '[laya_decisions_regression.sql:210 failure (message had a NULL part)]');
  end if;

  insert into public.client_notes (tenant_id, client_id, note_type, content) values (v_a, v_c, 'general', 'Called about the roster');
  select count(*) into v_n from public.laya_decisions where source_table = 'client_notes';
  if v_n <> 0 then fails := fails || coalesce('[E4 non-shift general note queued] ', '[laya_decisions_regression.sql:215 failure (message had a NULL part)]'); end if;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content)
  values (v_a, v_c, v_e1::text, 'progress', 'Rosa Participant slipped in the shower and bruised her arm. Wendy Worker helped her up.')
  returning id into v_note;
  select * into v_row from public.laya_decisions where source_table = 'client_notes' and source_id = v_note;
  if v_row.id is null or v_row.feature is distinct from 'care_note' or v_row.context_table is distinct from 'clients' or v_row.context_id is distinct from v_c then fails := fails || coalesce('[E4b progress note not queued as care_note] ', '[laya_decisions_regression.sql:220 failure (message had a NULL part)]'); end if;

  insert into public.feedback_submissions (tenant_id, submission_type, body) values (v_a, 'compliment', 'Lovely staff');
  select count(*) into v_n from public.laya_decisions where source_table = 'feedback_submissions';
  if v_n <> 0 then fails := fails || coalesce('[E5 compliment queued] ', '[laya_decisions_regression.sql:224 failure (message had a NULL part)]'); end if;
  insert into public.feedback_submissions (tenant_id, submission_type, name, body)
  values (v_a, 'complaint', 'Fiona Family', 'The worker shouted at Mum and grabbed her wrist.') returning id into v_fb;
  if not exists (select 1 from public.laya_decisions where source_table = 'feedback_submissions' and source_id = v_fb and feature = 'feedback') then
    fails := fails || coalesce('[E5b complaint not queued] ', '[laya_decisions_regression.sql:228 failure (message had a NULL part)]');
  end if;

  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status) values (v_a, v_e1, 'police_check', 'No file yet', 'valid');
  select count(*) into v_n from public.laya_decisions where source_table = 'document_compliance';
  if v_n <> 0 then fails := fails || coalesce('[E6 document without a file queued] ', '[laya_decisions_regression.sql:233 failure (message had a NULL part)]'); end if;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, file_path, file_bucket, ai_read)
  values (v_a, v_e1, 'car_insurance', 'My licence', 'pending_review', v_a::text || '/' || v_e1::text || '/worker-uploads/drivers-licence.pdf',
          'worker-documents', '{"document": "NSW driver licence"}'::jsonb)
  returning id into v_doc;
  if not exists (select 1 from public.laya_decisions where source_table = 'document_compliance' and source_id = v_doc
                  and context_table = 'employees' and context_id = v_e1) then
    fails := fails || coalesce('[E6b uploaded document not queued] ', '[laya_decisions_regression.sql:240 failure (message had a NULL part)]');
  end if;

  update public.laya_settings set features = features - 'family_chat' where tenant_id = v_a;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body) values (v_sess, v_a, 'family', 'Another message') returning id into v_msg2;
  if exists (select 1 from public.laya_decisions where source_id = v_msg2) then fails := fails || coalesce('[E7 queued with the feature off] ', '[laya_decisions_regression.sql:245 failure (message had a NULL part)]'); end if;
  update public.laya_settings set features = features || '{"family_chat": true}'::jsonb where tenant_id = v_a;

  update public.tenant_modules set is_enabled = false where tenant_id = v_a and module_id = 'ai';
  insert into public.helpdesk_tickets (tenant_id, subject, category, priority, requester_kind) values (v_a, 'AI off ticket', 'general', 'medium', 'staff') returning id into v_t2;
  if exists (select 1 from public.laya_decisions where source_id = v_t2) then fails := fails || coalesce('[E8 queued with the AI module off] ', '[laya_decisions_regression.sql:250 failure (message had a NULL part)]'); end if;
  update public.tenant_modules set is_enabled = true where tenant_id = v_a and module_id = 'ai';

  -- E9: a failure to queue never blocks the source write
  alter table public.laya_decisions add constraint laya_regression_block check (false) not valid;
  begin
    insert into public.helpdesk_tickets (tenant_id, subject, category, priority, requester_kind) values (v_a, 'Still saved', 'general', 'medium', 'staff') returning id into v_t2;
  exception when others then fails := fails || coalesce('[E9 enqueue failure blocked the ticket: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:257 failure (message had a NULL part)]');
  end;
  alter table public.laya_decisions drop constraint laya_regression_block;
  if v_t2 is null or not exists (select 1 from public.helpdesk_tickets where id = v_t2 and subject = 'Still saved') then fails := fails || coalesce('[E9b ticket missing] ', '[laya_decisions_regression.sql:260 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- J: job input
  -- ============================================================================================
  select id into v_d from public.laya_decisions where source_id = v_msg;
  v_j := public.laya_job_input(v_d);
  if coalesce(v_j->>'state', '') not like '%fell this morning%' or not coalesce((v_j->>'active')::boolean, false) or v_j->>'feature' is distinct from 'family_chat' then
    fails := fails || coalesce('[J1 chat job input wrong: ' || left(v_j::text, 200) || '] ', '[laya_decisions_regression.sql:268 failure (message had a NULL part)]');
  end if;
  if v_j->>'state' like '%how can we help%' then fails := fails || coalesce('[J1b staff message sent to Laya] ', '[laya_decisions_regression.sql:270 failure (message had a NULL part)]'); end if;
  select id into v_d from public.laya_decisions where source_id = v_t;
  v_j := public.laya_job_input(v_d);
  if coalesce(v_j->>'state', '') not like 'Invoice wrong%charged twice%' then fails := fails || coalesce('[J2 helpdesk state wrong] ', '[laya_decisions_regression.sql:273 failure (message had a NULL part)]'); end if;
  if not coalesce(v_j->'names' ? 'Rosa Participant' and v_j->'names' ? 'Fiona Family', false) then fails := fails || coalesce('[J2b helpdesk names missing: ' || (v_j->'names')::text || '] ', '[laya_decisions_regression.sql:274 failure (message had a NULL part)]'); end if;
  if v_j->'context'->>'current_priority' is distinct from 'medium' or v_j->'context'->>'current_category' is distinct from 'general' then fails := fails || coalesce('[J2c helpdesk context] ', '[laya_decisions_regression.sql:275 failure (message had a NULL part)]'); end if;
  if (v_j->'thresholds'->>'incident')::numeric is distinct from 0.3 then fails := fails || coalesce('[J2d tenant thresholds not passed] ', '[laya_decisions_regression.sql:276 failure (message had a NULL part)]'); end if;
  select id into v_d from public.laya_decisions where source_id = v_note;
  v_j := public.laya_job_input(v_d);
  if not coalesce(v_j->'names' ? 'Rosa Participant' and v_j->'names' ? 'Wendy Worker', false) or (v_j->'context'->>'already_reported')::boolean then
    fails := fails || coalesce('[J3 note names/context: ' || left(v_j::text, 300) || '] ', '[laya_decisions_regression.sql:280 failure (message had a NULL part)]');
  end if;
  -- J3b the author of a client note is found by auth user id too (NotesTab, log_participant_note and the
  -- SC workspace store auth.uid() in author_id): an employee's name via employees.user_id, anyone else's
  -- via profiles — so both are replaced before the text leaves (review fix, PR #58)
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content)
  values (v_a, v_c, v_wk::text, 'progress', 'wendy worker helped rosa up after a fall') returning id into v_note4;
  select id into v_d from public.laya_decisions where source_id = v_note4;
  v_j := public.laya_job_input(v_d);
  if not coalesce(v_j->'names' ? 'Wendy Worker' and v_j->'names' ? 'Rosa Participant', false) then fails := fails || coalesce('[J3b employee author by user id not in names: ' || (v_j->'names')::text || '] ', '[laya_decisions_regression.sql:289 failure (message had a NULL part)]'); end if;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content)
  values (v_a, v_c, v_mgr::text, 'progress', 'Laya Manager rang Rosa about a bruise') returning id into v_note5;
  select id into v_d from public.laya_decisions where source_id = v_note5;
  v_j := public.laya_job_input(v_d);
  if not coalesce(v_j->'names' ? 'Laya Manager', false) then fails := fails || coalesce('[J3c coordinator author (profile) not in names: ' || (v_j->'names')::text || '] ', '[laya_decisions_regression.sql:294 failure (message had a NULL part)]'); end if;
  select id into v_d from public.laya_decisions where source_id = v_doc;
  v_j := public.laya_job_input(v_d);
  if v_j->'context'->>'filed_document_type' is distinct from 'car_insurance' or coalesce(v_j->>'state', '') not like 'Document name: My licence%drivers-licence.pdf%NSW driver licence%' then
    fails := fails || coalesce('[J4 document job input: ' || left(v_j::text, 300) || '] ', '[laya_decisions_regression.sql:298 failure (message had a NULL part)]');
  end if;
  if v_j->>'state' like '%' || v_e1::text || '%' then fails := fails || coalesce('[J4b storage path ids sent to Laya] ', '[laya_decisions_regression.sql:300 failure (message had a NULL part)]'); end if;

  -- J5 incident already lodged for the shift → already_reported
  alter table public.client_shifts disable trigger user;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_a, v_c, v_e1, current_date - 1, '09:00', '11:00', 'completed') returning id into v_shift;
  alter table public.client_shifts enable trigger user;
  insert into public.incidents (tenant_id, client_id, shift_id, description, status) values (v_a, v_c, v_shift, 'Fall in the bathroom, reported by the worker', 'open');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (v_a, v_c, v_e1::text, 'progress', 'Fall in the bathroom — incident report done.', v_shift) returning id into v_note2;
  select id into v_d from public.laya_decisions where source_id = v_note2;
  if not coalesce((public.laya_job_input(v_d)->'context'->>'already_reported')::boolean, false) then fails := fails || coalesce('[J5 lodged incident not seen] ', '[laya_decisions_regression.sql:311 failure (message had a NULL part)]'); end if;
  -- J6 switched off after queuing → inactive
  update public.laya_settings set features = features - 'care_note' where tenant_id = v_a;
  if (public.laya_job_input(v_d)->>'active')::boolean then fails := fails || coalesce('[J6 disabled feature still active] ', '[laya_decisions_regression.sql:314 failure (message had a NULL part)]'); end if;
  update public.laya_settings set features = features || '{"care_note": true}'::jsonb where tenant_id = v_a;

  -- ============================================================================================
  -- C: complete
  -- ============================================================================================
  select count(*) into v_n from public.notifications where tenant_id = v_a;
  select id into v_d from public.laya_decisions where source_id = v_t;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object(
    'status', 'done', 'model', 'multilingual', 'latency_ms', 182, 'state_chars', 80, 'long_text', false, 'redactions', 2,
    'answers', '{"urgency": {"type": "score", "score": 1.6, "probabilities": [0.1, 0.2, 0.7], "answer_confidence": 0.7, "confidence": 0.3}}'::jsonb,
    'flags', '["urgent"]'::jsonb,
    'suggestions', '[{"kind": "priority", "value": "urgent", "current": "medium", "confidence": 0.7, "threshold": 0.5, "question": "urgency"}]'::jsonb));
  select * into v_row from public.laya_decisions where id = v_d;
  if v_row.status is distinct from 'done' or v_row.flags is distinct from array['urgent'] or v_row.latency_ms is distinct from 182 or v_row.completed_at is null then fails := fails || coalesce('[C1 done not recorded] ', '[laya_decisions_regression.sql:328 failure (message had a NULL part)]'); end if;
  select count(*) into v_n2 from public.notifications where tenant_id = v_a;
  if v_n2 <> v_n then fails := fails || coalesce('[C1b shadow mode notified ' || (v_n2 - v_n) || '] ', '[laya_decisions_regression.sql:330 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where tenant_id = v_a and action = 'laya_decision_flagged' and entity_id = v_t) then fails := fails || coalesce('[C1c flag not audited] ', '[laya_decisions_regression.sql:331 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t and priority = 'medium' and category = 'general') then fails := fails || coalesce('[C1d Laya changed the ticket] ', '[laya_decisions_regression.sql:332 failure (message had a NULL part)]'); end if;
  if (public.laya_complete_decision(v_d, '{"status": "error", "error_code": "laya_unavailable"}'::jsonb)->>'ok')::boolean then fails := fails || coalesce('[C2 completed twice] ', '[laya_decisions_regression.sql:333 failure (message had a NULL part)]'); end if;

  -- C3 suggest mode: a possible incident notifies the managers; nothing is lodged
  update public.laya_settings set mode = 'suggest' where tenant_id = v_a;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content)
  values (v_a, v_c, v_e1::text, 'progress', 'Rosa Participant was found on the floor and had a cut on her head.') returning id into v_note3;
  select id into v_d from public.laya_decisions where source_id = v_note3;
  select count(*) into v_n from public.incidents where tenant_id = v_a;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"incident_detected": {"type": "noul", "p_true": 0.81, "answer_confidence": 0.81, "confidence": 0.81}}'::jsonb,
    'flags', '["possible_incident"]'::jsonb, 'suggestions', '[]'::jsonb));
  if not coalesce((v_j->>'notified')::boolean, false) then fails := fails || coalesce('[C3 suggest mode did not notify] ', '[laya_decisions_regression.sql:344 failure (message had a NULL part)]'); end if;
  select count(*) into v_n2 from public.notifications where tenant_id = v_a and link = '/laya-review?decision=' || v_d::text and user_id in (v_admin, v_mgr);
  if v_n2 <> 2 then fails := fails || coalesce('[C3b managers notified ' || v_n2 || '] ', '[laya_decisions_regression.sql:346 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.notifications where link = '/laya-review?decision=' || v_d::text and user_id in (v_wk, v_aud)) then
    fails := fails || coalesce('[C3c worker/auditor notified] ', '[laya_decisions_regression.sql:348 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n2 from public.incidents where tenant_id = v_a;
  if v_n2 <> v_n then fails := fails || coalesce('[C3d Laya lodged an incident] ', '[laya_decisions_regression.sql:351 failure (message had a NULL part)]'); end if;

  -- C4 an error is recorded as an error
  select id into v_d from public.laya_decisions where source_id = v_fb;
  perform public.laya_complete_decision(v_d, '{"status": "error", "error_code": "laya_unavailable", "error_detail": "no answer within 15000 ms"}'::jsonb);
  select * into v_row from public.laya_decisions where id = v_d;
  if v_row.status is distinct from 'error' or v_row.error_code is distinct from 'laya_unavailable' or v_row.answers is not null then fails := fails || coalesce('[C4 error not recorded honestly] ', '[laya_decisions_regression.sql:357 failure (message had a NULL part)]'); end if;

  -- C5 "done" with no answers is refused; an unknown flag is refused
  select id into v_d from public.laya_decisions where source_id = v_note2;
  begin
    perform public.laya_complete_decision(v_d, '{"status": "done", "flags": []}'::jsonb);
    fails := fails || coalesce('[C5 done without answers accepted] ', '[laya_decisions_regression.sql:363 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'answers_required' then fails := fails || coalesce('[C5 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:364 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.laya_complete_decision(v_d, '{"status": "done", "answers": {}, "flags": ["verified"]}'::jsonb);
    fails := fails || coalesce('[C6 unknown flag accepted] ', '[laya_decisions_regression.sql:367 failure (message had a NULL part)]');
  exception when check_violation then null; end;

  -- C7 a document type suggestion never verifies the document
  select id into v_d from public.laya_decisions where source_id = v_doc;
  perform public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"doc_type": {"type": "choice", "choice": "drivers_licence", "probabilities": {"drivers_licence": 0.9}, "answer_confidence": 0.9, "confidence": 0.8}}'::jsonb,
    'flags', '["doc_type_mismatch"]'::jsonb,
    'suggestions', '[{"kind": "document_type", "value": "drivers_licence", "current": "car_insurance", "confidence": 0.9, "threshold": 0.6, "question": "doc_type"}]'::jsonb));
  if not exists (select 1 from public.document_compliance where id = v_doc and status = 'pending_review' and verified_at is null
                  and verified_by is null and document_type = 'car_insurance') then
    fails := fails || coalesce('[C7 Laya changed or verified the document] ', '[laya_decisions_regression.sql:378 failure (message had a NULL part)]');
  end if;

  -- C8 an urgent family message in suggest mode: managers told, the chat itself untouched
  insert into public.chat_messages (session_id, tenant_id, sender_type, body) values (v_sess, v_a, 'family', 'Please call now, he cannot breathe') returning id into v_msg2;
  select id into v_d from public.laya_decisions where source_id = v_msg2;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;  -- (dispatch secrets are fake)
  perform public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.9, "answer_confidence": 0.9, "confidence": 0.9}}'::jsonb,
    'flags', '["safety"]'::jsonb, 'suggestions', '[{"kind": "department", "value": "care", "current": null, "confidence": 0.66, "threshold": 0.5, "question": "department"}]'::jsonb));
  if not exists (select 1 from public.notifications where link = '/live-chat?session=' || v_sess::text and user_id = v_mgr) then fails := fails || coalesce('[C8 chat flag not notified] ', '[laya_decisions_regression.sql:388 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.chat_sessions where id = v_sess and status = 'waiting') then fails := fails || coalesce('[C8b Laya changed the chat status] ', '[laya_decisions_regression.sql:389 failure (message had a NULL part)]'); end if;

  -- C9 signed-in callers can't use the service-only functions
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin perform public.laya_complete_decision(v_d, '{"status": "error", "error_code": "x"}'::jsonb); fails := fails || coalesce('[C9 admin completed a decision] ', '[laya_decisions_regression.sql:394 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.laya_job_input(v_d); fails := fails || coalesce('[C9b admin read job input] ', '[laya_decisions_regression.sql:396 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.laya_enqueue(v_a, 'helpdesk', 'helpdesk_tickets', v_t, null, null); fails := fails || coalesce('[C9c admin enqueued] ', '[laya_decisions_regression.sql:398 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.laya_agent_input(v_a, 'communication_received', '{}'::jsonb); fails := fails || coalesce('[C9d admin read agent input] ', '[laya_decisions_regression.sql:400 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ============================================================================================
  -- R: review
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select id into v_d from public.laya_decisions where source_id = v_t;
  v_j := public.laya_review_decision(v_d, 'accepted', '{"priority": "urgent"}'::jsonb, 'Raised to urgent');
  if v_j->>'review_status' is distinct from 'accepted' then fails := fails || coalesce('[R1 review not recorded] ', '[laya_decisions_regression.sql:409 failure (message had a NULL part)]'); end if;
  select id into v_d2 from public.laya_decisions where source_id = v_fb;
  begin perform public.laya_review_decision(v_d2, 'dismissed'); fails := fails || coalesce('[R2 error decision reviewed] ', '[laya_decisions_regression.sql:411 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_reviewable' then fails := fails || coalesce('[R2 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:412 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_review_decision(v_d, 'approved'); fails := fails || coalesce('[R3 invalid outcome accepted] ', '[laya_decisions_regression.sql:413 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_outcome' then fails := fails || coalesce('[R3 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:414 failure (message had a NULL part)]'); end if; end;
  begin update public.laya_decisions set review_status = 'dismissed' where id = v_d; fails := fails || coalesce('[R4 direct update allowed] ', '[laya_decisions_regression.sql:415 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  select count(*) into v_n from public.laya_decisions;
  if v_n = 0 then fails := fails || coalesce('[R5 manager sees no decisions] ', '[laya_decisions_regression.sql:418 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin perform public.laya_review_decision(v_d, 'dismissed'); fails := fails || coalesce('[R6 other tenant reviewed] ', '[laya_decisions_regression.sql:420 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[R6 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:421 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.laya_decisions;
  if v_n <> 0 then fails := fails || coalesce('[R6b other tenant reads decisions: ' || v_n || '] ', '[laya_decisions_regression.sql:423 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.laya_decisions;
  if v_n <> 0 then fails := fails || coalesce('[R7 auditor reads decisions] ', '[laya_decisions_regression.sql:426 failure (message had a NULL part)]'); end if;
  begin perform public.laya_review_decision(v_d, 'dismissed'); fails := fails || coalesce('[R7b auditor reviewed] ', '[laya_decisions_regression.sql:427 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[R7b unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:428 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.laya_decisions;
  if v_n <> 0 then fails := fails || coalesce('[R8 worker reads decisions] ', '[laya_decisions_regression.sql:431 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.audit_logs where action = 'laya_decision_reviewed' and entity_id = v_d and user_id = v_mgr
                  and new_data->>'review_status' = 'accepted' and new_data->'final'->>'priority' = 'urgent') then
    fails := fails || coalesce('[R9 review not audited] ', '[laya_decisions_regression.sql:436 failure (message had a NULL part)]');
  end if;

  -- ============================================================================================
  -- Q / L: review queue and decision log
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.laya_review_queue(false);
  select id into v_d from public.laya_decisions where source_id = v_note3;
  if not exists (select 1 from jsonb_array_elements(v_j) x where x->>'id' = v_d::text and x->>'subject' = 'Rosa Participant'
                  and x->>'excerpt' like '%found on the floor%' and x->>'link' = '/client-management?tab=incidents') then
    fails := fails || coalesce('[Q1 flagged note not in the queue: ' || left(v_j::text, 300) || '] ', '[laya_decisions_regression.sql:448 failure (message had a NULL part)]');
  end if;
  -- the document suggestion was completed in shadow mode → not in the queue
  select id into v_d2 from public.laya_decisions where source_id = v_doc;
  if exists (select 1 from jsonb_array_elements(v_j) x where x->>'id' = v_d2::text) then fails := fails || coalesce('[Q2 shadow decision in the queue] ', '[laya_decisions_regression.sql:452 failure (message had a NULL part)]'); end if;
  perform public.laya_review_decision(v_d, 'dismissed', null, 'No injury — old cut');
  if exists (select 1 from jsonb_array_elements(public.laya_review_queue(false)) x where x->>'id' = v_d::text) then fails := fails || coalesce('[Q3 reviewed item still queued] ', '[laya_decisions_regression.sql:454 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from jsonb_array_elements(public.laya_review_queue(true)) x where x->>'id' = v_d::text and x->>'review_status' = 'dismissed') then
    fails := fails || coalesce('[Q3b include_reviewed missing it] ', '[laya_decisions_regression.sql:456 failure (message had a NULL part)]');
  end if;
  v_j := public.laya_decision_log(50);
  if coalesce((v_j->'counts'->>'error')::int, 0) < 2 or not exists (select 1 from jsonb_array_elements(v_j->'items') x where x->>'error_code' = 'dispatch_not_configured') then
    fails := fails || coalesce('[L1 log hides errors: ' || (v_j->'counts')::text || '] ', '[laya_decisions_regression.sql:460 failure (message had a NULL part)]');
  end if;
  if (v_j->'items')::text like '%found on the floor%' then fails := fails || coalesce('[L2 log carries note text] ', '[laya_decisions_regression.sql:462 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.laya_review_queue(false); fails := fails || coalesce('[Q4 auditor read the queue] ', '[laya_decisions_regression.sql:464 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[Q4 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:465 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- AG: agent input
  -- ============================================================================================
  insert into public.communications (tenant_id, direction, channel, to_address, from_address, subject, body_preview, status, triggered_by)
  values (v_a, 'inbound', 'email', 'intake@example.test', 'someone@example.test', 'Urgent: no worker arrived', 'Nobody came this morning and Dad needs his medication.', 'received', 'system')
  returning id into v_comm;
  v_j := public.laya_agent_input(v_a, 'communication_received', jsonb_build_object('communication_id', v_comm));
  if (v_j->>'active')::boolean then fails := fails || coalesce('[AG1 agent input active with agent events off] ', '[laya_decisions_regression.sql:476 failure (message had a NULL part)]'); end if;
  update public.laya_settings set features = features || '{"agent_events": true}'::jsonb where tenant_id = v_a;
  v_j := public.laya_agent_input(v_a, 'communication_received', jsonb_build_object('communication_id', v_comm));
  if v_j->>'schema' is distinct from 'triage' or coalesce(v_j->>'state', '') not like 'Urgent: no worker arrived%medication%' or v_j->>'entity_id' is distinct from v_comm::text then
    fails := fails || coalesce('[AG2 communication input: ' || left(v_j::text, 300) || '] ', '[laya_decisions_regression.sql:480 failure (message had a NULL part)]');
  end if;
  if coalesce((public.laya_agent_input(v_b, 'communication_received', jsonb_build_object('communication_id', v_comm))->>'active')::boolean, false) then
    fails := fails || coalesce('[AG2b tenant B (Laya off) agent input active] ', '[laya_decisions_regression.sql:483 failure (message had a NULL part)]');
  end if;
  if not coalesce((public.laya_agent_input(v_a, 'communication_received', '{"communication_id": "not-a-uuid"}'::jsonb)->>'no_source')::boolean, false) then
    fails := fails || coalesce('[AG3 bad id not no_source] ', '[laya_decisions_regression.sql:486 failure (message had a NULL part)]');
  end if;
  if not coalesce((public.laya_agent_input(v_a, 'shift_completed', '{}'::jsonb)->>'no_source')::boolean, false) then fails := fails || coalesce('[AG4 unknown event not no_source] ', '[laya_decisions_regression.sql:488 failure (message had a NULL part)]'); end if;
  v_j := public.laya_agent_input(v_a, 'document_uploaded', jsonb_build_object('entity_id', v_doc));
  if v_j->>'schema' is distinct from 'compliance' or v_j->'context'->>'filed_document_type' is distinct from 'car_insurance' then fails := fails || coalesce('[AG5 document input] ', '[laya_decisions_regression.sql:490 failure (message had a NULL part)]'); end if;
  -- AG6 tenant B with Laya on still cannot load tenant A's records by id
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_b, 'ai', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into public.laya_settings (tenant_id, enabled, mode, features) values (v_b, true, 'shadow', '{"agent_events": true}'::jsonb);
  v_j := public.laya_agent_input(v_b, 'document_uploaded', jsonb_build_object('entity_id', v_doc));
  if not coalesce((v_j->>'active')::boolean, false) or not coalesce((v_j->>'no_source')::boolean, false) then
    fails := fails || coalesce('[AG6 another tenant''s document loaded: ' || left(v_j::text, 200) || '] ', '[laya_decisions_regression.sql:497 failure (message had a NULL part)]');
  end if;
  v_j := public.laya_agent_input(v_b, 'communication_received', jsonb_build_object('communication_id', v_comm));
  if not coalesce((v_j->>'no_source')::boolean, false) then fails := fails || coalesce('[AG6b another tenant''s email loaded] ', '[laya_decisions_regression.sql:500 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- CF: confidential feedback stays with company / platform admins (review fix, PR #58)
  -- ============================================================================================
  -- (role postgres; tenant A is in Suggest mode since C3)
  insert into public.feedback_submissions (tenant_id, submission_type, name, body, is_confidential)
  values (v_a, 'complaint', 'Cora Confidential', 'Confidential: the night worker hit me and told me not to tell anyone.', true)
  returning id into v_fbc;
  select id into v_d from public.laya_decisions where source_table = 'feedback_submissions' and source_id = v_fbc;
  if v_d is null then fails := fails || coalesce('[CF0 confidential complaint not queued] ', '[laya_decisions_regression.sql:510 failure (message had a NULL part)]'); end if;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"incident_detected": {"type": "noul", "p_true": 0.9, "answer_confidence": 0.9, "confidence": 0.9}}'::jsonb,
    'flags', '["possible_incident"]'::jsonb, 'suggestions', '[]'::jsonb));
  if not coalesce((v_j->>'notified')::boolean, false) then fails := fails || coalesce('[CF1 confidential flag notified nobody] ', '[laya_decisions_regression.sql:515 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications where user_id = v_admin and link = '/laya-review?decision=' || v_d::text) then
    fails := fails || coalesce('[CF1b company admin not told about a confidential complaint] ', '[laya_decisions_regression.sql:517 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.notifications where user_id in (v_mgr, v_wk, v_aud) and link = '/laya-review?decision=' || v_d::text) then
    fails := fails || coalesce('[CF1c a manager / worker / auditor was told about a confidential complaint] ', '[laya_decisions_regression.sql:520 failure (message had a NULL part)]');
  end if;
  insert into public.feedback_submissions (tenant_id, submission_type, name, body)
  values (v_a, 'complaint', 'Nina Open', 'The worker was rough with Dad during the transfer.') returning id into v_fbn;
  select id into v_d2 from public.laya_decisions where source_table = 'feedback_submissions' and source_id = v_fbn;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d2;
  perform public.laya_complete_decision(v_d2, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"incident_detected": {"type": "noul", "p_true": 0.8, "answer_confidence": 0.8, "confidence": 0.8}}'::jsonb,
    'flags', '["possible_incident"]'::jsonb, 'suggestions', '[]'::jsonb));
  if not exists (select 1 from public.notifications where user_id = v_mgr and link = '/laya-review?decision=' || v_d2::text) then
    fails := fails || coalesce('[CF2 manager not told about non-confidential feedback] ', '[laya_decisions_regression.sql:530 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.laya_review_queue(true);
  if exists (select 1 from jsonb_array_elements(v_j) x where x->>'id' = v_d::text) or v_j::text like '%night worker%' then
    fails := fails || coalesce('[CF3 manager sees a confidential complaint in the review queue] ', '[laya_decisions_regression.sql:536 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from jsonb_array_elements(v_j) x where x->>'id' = v_d2::text and x->>'excerpt' like '%rough with Dad%') then
    fails := fails || coalesce('[CF3b manager does not see non-confidential feedback] ', '[laya_decisions_regression.sql:539 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.laya_decisions where id = v_d;
  if v_n <> 0 then fails := fails || coalesce('[CF4 manager reads the confidential decision row (answers, flags)] ', '[laya_decisions_regression.sql:542 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.laya_decisions where id = v_d2;
  if v_n <> 1 then fails := fails || coalesce('[CF4b manager cannot read a non-confidential feedback decision] ', '[laya_decisions_regression.sql:544 failure (message had a NULL part)]'); end if;
  begin perform public.laya_review_decision(v_d, 'dismissed'); fails := fails || coalesce('[CF5 manager reviewed a confidential decision] ', '[laya_decisions_regression.sql:545 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[CF5 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:546 failure (message had a NULL part)]'); end if; end;
  if exists (select 1 from jsonb_array_elements(public.laya_decision_log(200)->'items') x where x->>'id' = v_d::text) then
    fails := fails || coalesce('[CF6 confidential decision in the manager''s decision log] ', '[laya_decisions_regression.sql:548 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if not exists (select 1 from jsonb_array_elements(public.laya_review_queue(true)) x where x->>'id' = v_d::text and x->>'excerpt' like '%night worker%') then
    fails := fails || coalesce('[CF7 company admin cannot see the confidential complaint] ', '[laya_decisions_regression.sql:552 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.laya_decisions where id = v_d;
  if v_n <> 1 then fails := fails || coalesce('[CF7b company admin cannot read the confidential decision] ', '[laya_decisions_regression.sql:555 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- RL: hourly caps on what reaches the shared Laya server (review fix, PR #58)
  -- ============================================================================================
  -- RL1 a tenant that already sent 600 checks this hour: the next is recorded, not sent; the write stands
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, mode, net_request_id)
  select v_a, 'helpdesk', 'triage', 'helpdesk_tickets', gen_random_uuid(), 'suggest', -1 from generate_series(1, 600);
  insert into public.helpdesk_tickets (tenant_id, subject, category, priority, requester_kind)
  values (v_a, 'Over the cap', 'general', 'medium', 'staff') returning id into v_x;
  select * into v_row from public.laya_decisions where source_table = 'helpdesk_tickets' and source_id = v_x;
  if v_row.id is null or v_row.status is distinct from 'error' or v_row.error_code is distinct from 'laya_rate_limited' or v_row.net_request_id is not null then
    fails := fails || coalesce('[RL1 tenant over its hourly cap still sent: ' || coalesce(v_row.status, 'none') || '/' || coalesce(v_row.error_code, 'null') || '] ', '[laya_decisions_regression.sql:569 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.helpdesk_tickets where id = v_x) then fails := fails || coalesce('[RL1b capped ticket not saved] ', '[laya_decisions_regression.sql:571 failure (message had a NULL part)]'); end if;
  delete from public.laya_decisions where tenant_id = v_a and net_request_id = -1;
  -- RL2 anonymous public-form feedback (no auth.uid(), as submit-form writes it) is capped at 30 an hour
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, mode, net_request_id)
  select v_a, 'feedback', 'worker_feedback', 'feedback_submissions', gen_random_uuid(), 'suggest', -1 from generate_series(1, 30);
  insert into public.feedback_submissions (tenant_id, submission_type, body)
  values (v_a, 'complaint', 'Anonymous: the carer was rough again.') returning id into v_y;
  select * into v_row from public.laya_decisions where source_table = 'feedback_submissions' and source_id = v_y;
  if v_row.id is null or v_row.status is distinct from 'error' or v_row.error_code is distinct from 'laya_rate_limited' then
    fails := fails || coalesce('[RL2 anonymous feedback over the cap still sent: ' || coalesce(v_row.status, 'none') || '] ', '[laya_decisions_regression.sql:580 failure (message had a NULL part)]');
  end if;
  -- RL3 a signed-in participant's own complaint is not held by the anonymous cap
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  insert into public.feedback_submissions (tenant_id, submission_type, body)
  values (v_a, 'complaint', 'Signed in: my worker shouted at me.') returning id into v_z;
  perform set_config('request.jwt.claims', '', true);
  select * into v_row from public.laya_decisions where source_table = 'feedback_submissions' and source_id = v_z;
  if v_row.id is null or v_row.error_code is not distinct from 'laya_rate_limited' or v_row.net_request_id is null then
    fails := fails || coalesce('[RL3 signed-in complaint held by the anonymous cap: ' || coalesce(v_row.status, 'none') || '/' || coalesce(v_row.error_code, 'null') || '] ', '[laya_decisions_regression.sql:589 failure (message had a NULL part)]');
  end if;
  delete from public.laya_decisions where tenant_id = v_a and net_request_id = -1;

  -- ============================================================================================
  -- CH: one concerning family message, one alert (review fix, PR #58)
  -- ============================================================================================
  insert into public.chat_sessions (tenant_id, visitor_name, status) values (v_a, 'Fay Family', 'waiting') returning id into v_sess2;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at)
  values (v_sess2, v_a, 'family', 'Mum fell and hit her head', now() - interval '10 minutes') returning id into v_m;
  select id into v_d from public.laya_decisions where source_id = v_m;
  v_dd := v_dd || v_d;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.9, "answer_confidence": 0.9, "confidence": 0.9}}'::jsonb,
    'flags', '["safety"]'::jsonb, 'suggestions', '[]'::jsonb));
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/live-chat?session=' || v_sess2::text;
  if not coalesce((v_j->>'notified')::boolean, false) or v_n <> 1 then fails := fails || coalesce('[CH1 first chat flag not notified once: ' || v_n || '] ', '[laya_decisions_regression.sql:606 failure (message had a NULL part)]'); end if;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at)
  values (v_sess2, v_a, 'family', 'can someone call me', now() - interval '9 minutes') returning id into v_m;
  select id into v_d from public.laya_decisions where source_id = v_m;
  v_dd := v_dd || v_d;
  if coalesce(public.laya_job_input(v_d)->>'state', '') not like 'can someone call me%Mum fell%' then fails := fails || coalesce('[CH2a earlier unreviewed message not in context] ', '[laya_decisions_regression.sql:611 failure (message had a NULL part)]'); end if;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.85, "answer_confidence": 0.85, "confidence": 0.85}}'::jsonb,
    'flags', '["safety"]'::jsonb, 'suggestions', '[]'::jsonb));
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/live-chat?session=' || v_sess2::text;
  if coalesce((v_j->>'notified')::boolean, true) or v_n <> 1 then fails := fails || coalesce('[CH2 repeat flag in the same chat notified again: ' || v_n || '] ', '[laya_decisions_regression.sql:617 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.laya_decisions where id = v_d and 'already_notified_open_flag' = any(notes) and flags = array['safety'] and not notified) then
    fails := fails || coalesce('[CH2b repeat flag not recorded as a continuation (flag kept, no alert)] ', '[laya_decisions_regression.sql:619 failure (message had a NULL part)]');
  end if;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at)
  values (v_sess2, v_a, 'family', 'he is not answering at all', now() - interval '8 minutes') returning id into v_m;
  select id into v_d from public.laya_decisions where source_id = v_m;
  v_dd := v_dd || v_d;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.85, "answer_confidence": 0.85, "confidence": 0.85}}'::jsonb,
    'flags', '["urgent", "safety"]'::jsonb, 'suggestions', '[]'::jsonb));
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/live-chat?session=' || v_sess2::text;
  if not coalesce((v_j->>'notified')::boolean, false) or v_n <> 2 then fails := fails || coalesce('[CH3 a NEW flag type (urgent) in the chat not notified: ' || v_n || '] ', '[laya_decisions_regression.sql:630 failure (message had a NULL part)]'); end if;
  -- staff acknowledge every open flag ("Seen — I'm on it")
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  foreach v_x in array v_dd loop perform public.laya_review_decision(v_x, 'accepted'); end loop;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at)
  values (v_sess2, v_a, 'family', 'thanks', now() - interval '7 minutes') returning id into v_m;
  select id into v_d from public.laya_decisions where source_id = v_m;
  v_s := public.laya_job_input(v_d)->>'state';
  if v_s is distinct from 'thanks' then fails := fails || coalesce('[CH4 messages staff already reviewed sent to Laya again: ' || coalesce(v_s, 'null') || '] ', '[laya_decisions_regression.sql:641 failure (message had a NULL part)]'); end if;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.7, "answer_confidence": 0.7, "confidence": 0.7}}'::jsonb,
    'flags', '["safety"]'::jsonb, 'suggestions', '[]'::jsonb));
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/live-chat?session=' || v_sess2::text;
  if not coalesce((v_j->>'notified')::boolean, false) or v_n <> 3 then fails := fails || coalesce('[CH5 a flag after staff reviewed the earlier ones not notified: ' || v_n || '] ', '[laya_decisions_regression.sql:647 failure (message had a NULL part)]'); end if;
  -- CH6 an alert nobody acknowledged for over an hour does not silence a later one
  update public.laya_decisions set completed_at = now() - interval '2 hours' where id = v_d;
  insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at)
  values (v_sess2, v_a, 'family', 'still waiting for a call', now() - interval '6 minutes') returning id into v_m;
  select id into v_d from public.laya_decisions where source_id = v_m;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  v_j := public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"safety_concern": {"type": "noul", "p_true": 0.7, "answer_confidence": 0.7, "confidence": 0.7}}'::jsonb,
    'flags', '["safety"]'::jsonb, 'suggestions', '[]'::jsonb));
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/live-chat?session=' || v_sess2::text;
  if not coalesce((v_j->>'notified')::boolean, false) or v_n <> 4 then fails := fails || coalesce('[CH6 an hour-old unacknowledged alert silenced a new one: ' || v_n || '] ', '[laya_decisions_regression.sql:658 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- HA: a Helpdesk suggestion never lowers a priority, checked against the ticket as it is now
  -- ============================================================================================
  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind)
  values (v_a, 'Carer did not come', 'Nobody came today and Dad needs his tablets', 'general', 'medium', 'staff') returning id into v_t3;
  select id into v_d3 from public.laya_decisions where source_table = 'helpdesk_tickets' and source_id = v_t3;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d3;
  perform public.laya_complete_decision(v_d3, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"urgency": {"type": "score", "score": 1.2, "probabilities": [0.1, 0.6, 0.3], "answer_confidence": 0.6, "confidence": 0.2}}'::jsonb,
    'flags', '[]'::jsonb,
    'suggestions', '[{"kind": "category", "value": "care", "current": "general", "confidence": 0.7, "threshold": 0.5, "question": "department"},
                     {"kind": "priority", "value": "high", "current": "medium", "confidence": 0.9, "threshold": 0.75, "question": "urgency"}]'::jsonb));
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.helpdesk_update(v_t3, null, 'urgent');  -- a coordinator raises it by hand after Laya looked
  begin perform public.laya_apply_helpdesk_suggestion(v_d3, array['priority']); fails := fails || coalesce('[HA1 stale "high" applied to an urgent ticket] ', '[laya_decisions_regression.sql:675 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'suggestion_outdated' then fails := fails || coalesce('[HA1 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:676 failure (message had a NULL part)]'); end if; end;
  begin perform public.laya_apply_helpdesk_suggestion(v_d3, array['priority', 'category']); fails := fails || coalesce('[HA1b "apply both" with a stale priority applied] ', '[laya_decisions_regression.sql:677 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'suggestion_outdated' then fails := fails || coalesce('[HA1b unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:678 failure (message had a NULL part)]'); end if; end;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t3 and priority = 'urgent' and category = 'general') then
    fails := fails || coalesce('[HA1c a refused suggestion changed the ticket] ', '[laya_decisions_regression.sql:680 failure (message had a NULL part)]');
  end if;
  if (select review_status from public.laya_decisions where id = v_d3) is not null then fails := fails || coalesce('[HA1d a refused suggestion recorded a verdict] ', '[laya_decisions_regression.sql:682 failure (message had a NULL part)]'); end if;
  perform public.laya_apply_helpdesk_suggestion(v_d3, array['category'], 'Care team');
  if not exists (select 1 from public.helpdesk_tickets where id = v_t3 and priority = 'urgent' and category = 'care') then
    fails := fails || coalesce('[HA2 live category suggestion not applied (or priority moved)] ', '[laya_decisions_regression.sql:685 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.laya_decisions where id = v_d3 and review_status = 'accepted' and reviewed_by = v_mgr
                  and review_final->>'priority' = 'urgent' and review_final->>'category' = 'care' and review_note = 'Care team') then
    fails := fails || coalesce('[HA2b verdict not recorded with the final values] ', '[laya_decisions_regression.sql:689 failure (message had a NULL part)]');
  end if;
  begin perform public.laya_apply_helpdesk_suggestion(v_d3, array['category']); fails := fails || coalesce('[HA3 applied twice] ', '[laya_decisions_regression.sql:691 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_already_reviewed' then fails := fails || coalesce('[HA3 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:692 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.audit_logs where action = 'helpdesk_ticket_updated' and entity_id = v_t3 and user_id = v_mgr
                  and new_data->>'category' = 'care' and old_data->>'category' = 'general') then
    fails := fails || coalesce('[HA2c applied suggestion did not go through helpdesk_update''s audit] ', '[laya_decisions_regression.sql:697 failure (message had a NULL part)]');
  end if;
  -- HA4 a suggestion still above the live priority is applied
  insert into public.helpdesk_tickets (tenant_id, subject, category, priority, requester_kind)
  values (v_a, 'Roster question', 'general', 'medium', 'staff') returning id into v_t4;
  select id into v_d from public.laya_decisions where source_table = 'helpdesk_tickets' and source_id = v_t4;
  update public.laya_decisions set status = 'pending', error_code = null, error_detail = null, completed_at = null where id = v_d;
  perform public.laya_complete_decision(v_d, jsonb_build_object('status', 'done', 'model', 'multilingual',
    'answers', '{"urgency": {"type": "score", "score": 1.5, "probabilities": [0.05, 0.4, 0.55], "answer_confidence": 0.55, "confidence": 0.2}}'::jsonb,
    'flags', '[]'::jsonb,
    'suggestions', '[{"kind": "priority", "value": "high", "current": "medium", "confidence": 0.95, "threshold": 0.75, "question": "urgency"}]'::jsonb));
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.laya_apply_helpdesk_suggestion(v_d, array['priority']);
  if not exists (select 1 from public.helpdesk_tickets where id = v_t4 and priority = 'high') then fails := fails || coalesce('[HA4 live raise not applied] ', '[laya_decisions_regression.sql:711 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin perform public.laya_apply_helpdesk_suggestion(v_d, array['priority']); fails := fails || coalesce('[HA5 other tenant applied] ', '[laya_decisions_regression.sql:713 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[HA5 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:714 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.laya_apply_helpdesk_suggestion(v_d, array['priority']); fails := fails || coalesce('[HA5b auditor applied] ', '[laya_decisions_regression.sql:716 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[HA5b unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:717 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.laya_apply_helpdesk_suggestion(v_dd[1], array['priority']); fails := fails || coalesce('[HA6 a chat decision applied to a ticket] ', '[laya_decisions_regression.sql:719 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'decision_not_found' then fails := fails || coalesce('[HA6 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:720 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- FL: failing checks behind the review queue are said out loud (review fix, PR #58)
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.laya_check_failures(7);
  -- v_fb (laya_unavailable) and v_y (laya_rate_limited) are non-confidential feedback failures
  if coalesce((v_j->>'failed')::int, 0) < 2 or not coalesce(v_j->'by_feature' ? 'feedback', false) or v_j->'last' is null or v_j->'last'->>'error_code' is null then
    fails := fails || coalesce('[FL1 failed checks not reported: ' || left(v_j::text, 300) || '] ', '[laya_decisions_regression.sql:732 failure (message had a NULL part)]');
  end if;
  v_n := (v_j->>'failed')::int; v_n2 := (v_j->>'lost')::int;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, mode, status, error_code, completed_at)
  values (v_a, 'care_note', 'worker_feedback', 'client_notes', gen_random_uuid(), 'suggest', 'error', 'no_text', now()),
         (v_a, 'document', 'compliance', 'document_compliance', gen_random_uuid(), 'suggest', 'error', 'laya_disabled', now());
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, mode, created_at)
  values (v_a, 'care_note', 'worker_feedback', 'client_notes', gen_random_uuid(), 'suggest', now() - interval '20 minutes');
  insert into public.laya_decisions (tenant_id, feature, schema_name, source_table, source_id, mode, status, error_code, completed_at)
  values (v_a, 'feedback', 'worker_feedback', 'feedback_submissions', v_fbc, 'suggest', 'error', 'laya_unavailable', now());
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.laya_check_failures(7);
  if (v_j->>'failed')::int is distinct from v_n then fails := fails || coalesce('[FL2 no_text / laya_disabled / a confidential failure counted for a manager: ' || (v_j->>'failed') || ' vs ' || v_n || '] ', '[laya_decisions_regression.sql:747 failure (message had a NULL part)]'); end if;
  if v_n2 is null or (v_j->>'lost')::int is distinct from v_n2 + 1 then fails := fails || coalesce('[FL3 a check pending for 20 minutes not counted as lost] ', '[laya_decisions_regression.sql:748 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if (public.laya_check_failures(7)->>'failed')::int is distinct from v_n + 1 then fails := fails || coalesce('[FL4 admin not told about a failed confidential check] ', '[laya_decisions_regression.sql:750 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  v_j := public.laya_check_failures(7);
  if (v_j->>'failed')::int is distinct from 0 or (v_j->>'lost')::int is distinct from 0 then fails := fails || coalesce('[FL5 another tenant sees A''s failures] ', '[laya_decisions_regression.sql:753 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.laya_check_failures(7); fails := fails || coalesce('[FL6 auditor read check failures] ', '[laya_decisions_regression.sql:755 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[FL6 unexpected: ' || sqlerrm || '] ', '[laya_decisions_regression.sql:756 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and (p.proname like 'laya\_%' or p.proname like '\_laya\_%' or p.proname like 'tg\_laya\_%')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%');
  if v_s is not null then fails := fails || coalesce('[V1 search_path not pinned: ' || v_s || '] ', '[laya_decisions_regression.sql:768 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('laya_enqueue', 'laya_complete_decision', 'laya_update_settings', 'laya_review_decision', 'tg_laya_enqueue_source', 'tg_agents_laya_scope',
                       'laya_apply_helpdesk_suggestion');
  if v_s is not null then fails := fails || coalesce('[V2 writer not VOLATILE: ' || v_s || '] ', '[laya_decisions_regression.sql:774 failure (message had a NULL part)]'); end if;
  select string_agg(t, ', ') into v_s
    from unnest(array['laya_settings', 'laya_decisions']) t
   where not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only');
  if v_s is not null then fails := fails || coalesce('[V3 missing auditor write block: ' || v_s || '] ', '[laya_decisions_regression.sql:778 failure (message had a NULL part)]'); end if;
  select string_agg(c.relname, ', ') into v_s from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('laya_settings', 'laya_decisions') and not c.relrowsecurity;
  if v_s is not null then fails := fails || coalesce('[V4 RLS off: ' || v_s || '] ', '[laya_decisions_regression.sql:781 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and (p.proname like 'laya\_%' or p.proname like '\_laya\_%')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_s is not null then fails := fails || coalesce('[V5 anon can execute: ' || v_s || '] ', '[laya_decisions_regression.sql:786 failure (message had a NULL part)]'); end if;
  select string_agg(f, ', ') into v_s
    from unnest(array['public.laya_enqueue(uuid,text,text,uuid,text,uuid)', 'public.laya_job_input(uuid)',
                      'public.laya_complete_decision(uuid,jsonb)', 'public.laya_agent_input(uuid,text,jsonb)']) f
   where has_function_privilege('authenticated', f::regprocedure, 'execute');
  if v_s is not null then fails := fails || coalesce('[V6 authenticated can execute service functions: ' || v_s || '] ', '[laya_decisions_regression.sql:791 failure (message had a NULL part)]'); end if;
  if public._laya_default_thresholds() is distinct from
     '{"urgent": 0.5, "high": 0.75, "safety": 0.6, "churn": 0.6, "incident": 0.6, "department": 0.5, "doc_type": 0.6}'::jsonb then
    fails := fails || coalesce('[V7 default thresholds changed without the TypeScript mirror] ', '[laya_decisions_regression.sql:794 failure (message had a NULL part)]');
  end if;
  -- V7b every default sits above what a no-signal (uniform) answer gives: 1/3 for the top of three
  -- urgency levels, 2/3 for the top two, 0.5 for a yes/no question (review fix, PR #58)
  v_j := public._laya_default_thresholds();
  if coalesce((v_j->>'urgent')::numeric, 0) <= 1.0/3 or coalesce((v_j->>'high')::numeric, 0) <= 2.0/3 or coalesce((v_j->>'safety')::numeric, 0) <= 0.5
     or coalesce((v_j->>'incident')::numeric, 0) <= 0.5 or coalesce((v_j->>'churn')::numeric, 0) <= 0.5 then
    fails := fails || coalesce('[V7b a default threshold is at or below its no-signal value: ' || v_j::text || '] ', '[laya_decisions_regression.sql:801 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from pg_trigger where tgname in ('trg_laya_chat_message', 'trg_laya_helpdesk_ticket', 'trg_laya_client_note',
                                                            'trg_laya_shift_note', 'trg_laya_feedback', 'trg_laya_document', 'trg_agents_laya_scope');
  if v_n <> 7 then fails := fails || coalesce('[V8 triggers missing: ' || v_n || '/7] ', '[laya_decisions_regression.sql:805 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'LAYA DECISIONS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'laya decisions regression: all checks passed';
end $$;

rollback;
