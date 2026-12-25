-- Worker gaps round 4 (20261002040000 / 040100 / 040200) and the PR #44 owner decisions (040300 /
-- 040400): the worker files an "Other document" from the phone into its own worker-documents bucket
-- (G5), pay slips get the provider's branding through _tenant_branding (G10), and shift swaps are
-- requested on the phone, accepted by the named colleague, then decided by a manager, with outcomes
-- told by app notice and SMS (G21). Round 3 decisions (040500): the colleague is also texted when
-- asked (day/time and the requester's first name only), and Tier 1 auditors with a live assignment
-- read worker uploads, read-only, every open logged.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_emp uuid; v_emp2 uuid; v_emp3 uuid; v_wu uuid; v_wu2 uuid; v_mgr uuid; v_tok text; v_tok2 uuid; v_tok2s text;
  v_path text; v_doc uuid; v_j jsonb; v_n int; v_n2 int; v_s text; v_client uuid; v_sh1 uuid; v_sh2 uuid; v_sh3 uuid; v_sh4 uuid;
  v_req uuid; v_req2 uuid; v_req3 uuid; v_clash uuid; v_x uuid; v_client2 uuid; v_client3 uuid; v_d date := current_date + 5;
  v_aud uuid; v_aud2 uuid; v_aud3 uuid; v_admin uuid; v_ok boolean;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'g4-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Care', 'g4o-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_wu := gen_random_uuid(); v_wu2 := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_wu, 'g4w-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
         (v_wu2, 'g4b-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
         (v_mgr, 'g4m-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wu, v_t, 'Alice Johnson'), (v_wu2, v_t, 'Ben Carter'), (v_mgr, v_t, 'David Nguyen')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id) values (v_t, 'Alice Johnson', 'alice-g4@example.test', true, v_wu) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id) values (v_t, 'Ben Carter', 'ben-g4@example.test', true, v_wu2) returning id into v_emp2;
  insert into public.employees (tenant_id, full_name, email, is_active) values (v_t2, 'Other Tenant Worker', 'o-g4@example.test', true) returning id into v_emp3;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select session_token into v_tok2s from public.worker_mobile_issue_session(v_emp2, '{}'::jsonb);

  -- ── G5 ─────────────────────────────────────────────────────────────────────────────────────────
  -- D1: only the service role (the edge function) can record a document
  if has_function_privilege('anon', 'public.worker_mobile_add_document(text,text,text,text,text,integer,date,date,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.worker_mobile_add_document(text,text,text,text,text,integer,date,date,jsonb)', 'execute') then
    fails := fails || coalesce('[D1 add_document callable by clients] ', '[worker_gaps_round4_regression.sql:40 failure (message had a NULL part)]');
  end if;

  v_path := v_t || '/' || v_emp || '/worker-uploads/1-licence.pdf';
  -- D2: refused when the file isn't in storage
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null, current_date + 400, null);
    fails := fails || coalesce('[D2 missing file accepted] ', '[worker_gaps_round4_regression.sql:47 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%file_not_uploaded%' then fails := fails || coalesce('[D2 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:48 failure (message had a NULL part)]'); end if; end;
  -- D2b: the file has to be in the worker-documents bucket — the same key in compliance-docs (the paid
  -- template bucket) doesn't count
  insert into storage.objects (bucket_id, name) values ('compliance-docs', v_path);
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null, current_date + 400, null);
    fails := fails || coalesce('[D2b compliance-docs file accepted] ', '[worker_gaps_round4_regression.sql:54 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%file_not_uploaded%' then fails := fails || coalesce('[D2b ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:55 failure (message had a NULL part)]'); end if; end;
  insert into storage.objects (bucket_id, name) values ('worker-documents', v_path);
  -- W1: private bucket, scanned like every other (upload_scan_policy row → the quarantine trigger records a scan)
  if not exists (select 1 from storage.buckets where id = 'worker-documents' and not public) then fails := fails || coalesce('[W1 bucket missing or public] ', '[worker_gaps_round4_regression.sql:58 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.upload_scan_policy where bucket = 'worker-documents' and mode <> 'off') then fails := fails || coalesce('[W2 not in scan policy] ', '[worker_gaps_round4_regression.sql:59 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.upload_scans where bucket = 'worker-documents' and path = v_path and tenant_id = v_t) then
    fails := fails || coalesce('[W3 upload not queued for scan] ', '[worker_gaps_round4_regression.sql:61 failure (message had a NULL part)]');
  end if;
  -- W4: storage RLS — the worker reads their own folder, a colleague doesn't, staff do; no client writes
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'worker-documents' and name = v_path;
  execute 'reset role';
  if v_n <> 1 then fails := fails || coalesce('[W4 worker can''t read own upload] ', '[worker_gaps_round4_regression.sql:68 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'worker-documents' and name = v_path;
  execute 'reset role';
  if v_n <> 0 then fails := fails || coalesce('[W5 colleague reads another worker''s upload] ', '[worker_gaps_round4_regression.sql:73 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'worker-documents' and name = v_path;
  execute 'reset role';
  if v_n <> 1 then fails := fails || coalesce('[W6 staff can''t read the upload] ', '[worker_gaps_round4_regression.sql:78 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
              and (coalesce(qual, '') like '%worker-documents%' or coalesce(with_check, '') like '%worker-documents%')) then
    fails := fails || coalesce('[W7 a client write policy exists on worker-documents] ', '[worker_gaps_round4_regression.sql:82 failure (message had a NULL part)]');
  end if;
  -- D3: another worker's folder, a bad type, an oversize file are refused
  begin
    perform public.worker_mobile_add_document(v_tok2s, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || coalesce('[D3 other folder accepted] ', '[worker_gaps_round4_regression.sql:87 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%invalid_file_path%' then fails := fails || coalesce('[D3 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:88 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_add_document(v_tok, 'worker_screening', 'Screening', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || coalesce('[D4 screening type accepted] ', '[worker_gaps_round4_regression.sql:91 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%invalid_document_type%' then fails := fails || coalesce('[D4 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:92 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 11 * 1024 * 1024, null, null, null);
    fails := fails || coalesce('[D5 oversize accepted] ', '[worker_gaps_round4_regression.sql:95 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%invalid_file_size%' then fails := fails || coalesce('[D5 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:96 failure (message had a NULL part)]'); end if; end;

  -- D6: filed as pending review, never blocking, the AI read only fills what the worker left blank; managers told
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_doc := public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null,
                                             current_date + 400, jsonb_build_object('expiry_date', (current_date + 999)::text, 'issue_date', (current_date - 30)::text));
  select count(*) into v_n2 from public.notifications where user_id = v_mgr and link like '/hr/employees/%documents';
  if not exists (select 1 from public.document_compliance where id = v_doc and status = 'pending_review' and blocks_shifts = false
                 and source = 'worker_mobile' and file_bucket = 'worker-documents'
                 and expiry_date = current_date + 400 and issued_date = current_date - 30 and verified_at is null) then
    fails := fails || coalesce('[D6 row ' || coalesce((select row_to_json(d)::text from public.document_compliance d where d.id = v_doc), 'null') || '] ', '[worker_gaps_round4_regression.sql:106 failure (message had a NULL part)]');
  end if;
  if v_n2 < 1 then fails := fails || coalesce('[D7 managers not told] ', '[worker_gaps_round4_regression.sql:108 failure (message had a NULL part)]'); end if;
  if public.worker_compliance_gap(v_emp, current_date) is not null then fails := fails || coalesce('[D8 upload blocks shifts] ', '[worker_gaps_round4_regression.sql:109 failure (message had a NULL part)]'); end if;
  -- D9: the same file can't be filed twice
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Again', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || coalesce('[D9 duplicate accepted] ', '[worker_gaps_round4_regression.sql:113 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%file_already_filed%' then fails := fails || coalesce('[D9 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:114 failure (message had a NULL part)]'); end if; end;

  -- D10: the phone's employee file shows it with its state
  v_j := public.worker_mobile_get_profile(v_tok);
  select d into v_j from jsonb_array_elements(v_j->'documents') d where d->>'id' = v_doc::text;
  if v_j is null or coalesce((v_j->>'verified')::boolean, true) or v_j->>'source' is distinct from 'worker_mobile' or not coalesce((v_j->>'has_file')::boolean, false) then
    fails := fails || coalesce('[D10 profile ' || coalesce(v_j::text, 'null') || '] ', '[worker_gaps_round4_regression.sql:120 failure (message had a NULL part)]');
  end if;

  -- D11: workers can't tick off; a manager can, and it becomes valid
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.verify_document_compliance(v_doc);
    fails := fails || coalesce('[D11 worker verified own doc] ', '[worker_gaps_round4_regression.sql:127 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.verify_document_compliance(v_doc, 'sighted_original');   -- how it was checked is required (C19)
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.document_compliance where id = v_doc and status = 'valid' and verified_by = v_mgr) then fails := fails || coalesce('[D12 not verified] ', '[worker_gaps_round4_regression.sql:132 failure (message had a NULL part)]'); end if;

  -- ── G10 ────────────────────────────────────────────────────────────────────────────────────────
  if has_function_privilege('authenticated', 'public._tenant_branding(uuid)', 'execute') or has_function_privilege('anon', 'public._tenant_branding(uuid)', 'execute') then
    fails := fails || coalesce('[B1 _tenant_branding callable by clients] ', '[worker_gaps_round4_regression.sql:136 failure (message had a NULL part)]');
  end if;
  insert into public.invoice_settings (tenant_id, logo_url) values (v_t, 'https://cdn.example.test/logo.png')
    on conflict (tenant_id) do update set logo_url = excluded.logo_url;
  v_j := public._tenant_branding(v_t);
  if v_j->>'logo_url' is distinct from 'https://cdn.example.test/logo.png' or coalesce((v_j->>'verified')::boolean, true) then fails := fails || coalesce('[B2 ' || v_j::text || '] ', '[worker_gaps_round4_regression.sql:141 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.get_tenant_branding() is distinct from public._tenant_branding(v_t) then fails := fails || coalesce('[B3 get_tenant_branding changed] ', '[worker_gaps_round4_regression.sql:143 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- ── G21 ────────────────────────────────────────────────────────────────────────────────────────
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Swap Client', 'ndis', 'active') returning id into v_client;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Swap Client Two', 'ndis', 'active') returning id into v_client2;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Swap Client Three', 'ndis', 'active') returning id into v_client3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client, v_emp, v_d, '09:00', '13:00', 'scheduled') returning id into v_sh1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client, v_emp2, v_d + 1, '14:00', '18:00', 'scheduled') returning id into v_sh2;
  -- Ben clashes with Alice's shift at first
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client2, v_emp2, v_d, '10:00', '12:00', 'scheduled') returning id into v_sh3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client, v_emp, current_date - 2, '09:00', '13:00', 'scheduled') returning id into v_sh4;

  -- S1: a busy colleague isn't offered, and asking them is refused without saying why
  if exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp2) then fails := fails || coalesce('[S1 busy colleague offered] ', '[worker_gaps_round4_regression.sql:161 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, null, null);
    fails := fails || coalesce('[S2 clash accepted] ', '[worker_gaps_round4_regression.sql:164 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%isn''t available%' then fails := fails || coalesce('[S2 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:165 failure (message had a NULL part)]'); end if; end;
  update public.client_shifts set status = 'cancelled' where id = v_sh3;
  if not exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp2) then fails := fails || coalesce('[S3 free colleague missing] ', '[worker_gaps_round4_regression.sql:167 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp3) then fails := fails || coalesce('[S4 other tenant offered] ', '[worker_gaps_round4_regression.sql:168 failure (message had a NULL part)]'); end if;

  -- S5: past shifts, other people's shifts and other tenants' workers are refused
  begin perform public.worker_mobile_request_swap(v_tok, v_sh4, v_emp2, null, null); fails := fails || coalesce('[S5 past shift accepted] ', '[worker_gaps_round4_regression.sql:171 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%shift_not_swappable%' then fails := fails || coalesce('[S5 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:172 failure (message had a NULL part)]'); end if; end;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh2, v_emp2, null, null); fails := fails || coalesce('[S6 someone else''s shift accepted] ', '[worker_gaps_round4_regression.sql:173 failure (message had a NULL part)]');
  exception when others then null; end;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp3, null, null); fails := fails || coalesce('[S7 other tenant accepted] ', '[worker_gaps_round4_regression.sql:175 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%colleague_not_found%' then fails := fails || coalesce('[S7 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:176 failure (message had a NULL part)]'); end if; end;

  -- S8: the return options are the colleague's swappable shifts
  if not exists (select 1 from public.worker_mobile_swap_return_options(v_tok, v_sh1, v_emp2) o where o.shift_id = v_sh2) then fails := fails || coalesce('[S8 return option missing] ', '[worker_gaps_round4_regression.sql:179 failure (message had a NULL part)]'); end if;

  -- Alice has a mobile; Ben has one too but turned shift-swap texts off.
  update public.employees set phone = '+61400000001' where id = v_emp;
  update public.employees set phone = '+61400000002' where id = v_emp2;
  insert into public.notification_preferences (user_id, event_type, channel, is_enabled) values (v_wu2, 'shift_swap', 'sms', false)
    on conflict (user_id, event_type, channel) do update set is_enabled = false;

  -- S9: a two-way request goes to the colleague first: they're told, the managers are not
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  select count(*) into v_n2 from public.notifications where user_id = v_wu2;
  v_req := public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, v_sh2, 'Family thing');
  if (select status from public.shift_swap_requests where id = v_req) is distinct from 'pending_colleague' then fails := fails || coalesce('[S9 not pending_colleague] ', '[worker_gaps_round4_regression.sql:191 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.notifications where user_id = v_mgr) <> v_n then fails := fails || coalesce('[S9b managers told before the colleague accepted] ', '[worker_gaps_round4_regression.sql:192 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.notifications where user_id = v_wu2) <> v_n2 + 1 then fails := fails || coalesce('[S9c colleague not told] ', '[worker_gaps_round4_regression.sql:193 failure (message had a NULL part)]'); end if;
  -- Q1: being asked goes through the notice path: app notice sent, text suppressed (Ben opted out); first
  -- name, day and time only — no client, no surname, not the requester's note
  if not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'asked' and employee_id = v_emp2 and channel = 'in_app' and status = 'sent')
     or not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'asked' and employee_id = v_emp2 and channel = 'sms'
                     and status = 'suppressed' and detail like '%turned%off%') then
    fails := fails || coalesce('[Q1 asked notices ' || coalesce((select jsonb_agg(to_jsonb(n))::text from public.shift_swap_notices n where n.request_id = v_req), 'none') || '] ', '[worker_gaps_round4_regression.sql:199 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'asked'
              and (message like '%Swap Client%' or message like '%Johnson%' or message like '%Family thing%' or message not like '%Alice asked you to take%'))
     or exists (select 1 from public.notifications where user_id = v_wu2 and title = 'Shift swap request'
                 and (message like '%Swap Client%' or message like '%Family thing%')) then
    fails := fails || coalesce('[Q2 asked text leaks client/surname/note] ', '[worker_gaps_round4_regression.sql:205 failure (message had a NULL part)]');
  end if;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, null, null); fails := fails || coalesce('[S10 double request accepted] ', '[worker_gaps_round4_regression.sql:207 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_already_pending%' then fails := fails || coalesce('[S10 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:208 failure (message had a NULL part)]'); end if; end;
  -- S11: the colleague sees it on the phone, can answer, and never sees the requester's client
  v_j := public.worker_mobile_get_swaps(v_tok2s);
  if jsonb_array_length(v_j) is distinct from 1 or coalesce((v_j->0->>'mine')::boolean, true) or not coalesce((v_j->0->>'can_answer')::boolean, false)
     or v_j->0->>'other_name' is distinct from 'Alice Johnson' then fails := fails || coalesce('[S11 colleague view ' || v_j::text || '] ', '[worker_gaps_round4_regression.sql:212 failure (message had a NULL part)]'); end if;
  if v_j::text like '%Swap Client%' then fails := fails || coalesce('[S11b client name shown to the colleague] ', '[worker_gaps_round4_regression.sql:213 failure (message had a NULL part)]'); end if;
  if (public.worker_mobile_get_swaps(v_tok)->0->>'can_answer')::boolean then fails := fails || coalesce('[S11c requester can answer own request] ', '[worker_gaps_round4_regression.sql:214 failure (message had a NULL part)]'); end if;

  -- S12: no direct writes; workers can't decide
  if has_table_privilege('authenticated', 'public.shift_swap_requests', 'insert') or has_table_privilege('authenticated', 'public.shift_swap_requests', 'update')
     or has_table_privilege('authenticated', 'public.shift_swap_notices', 'insert') or has_table_privilege('authenticated', 'public.shift_swap_notices', 'update') then
    fails := fails || coalesce('[S12 direct writes granted] ', '[worker_gaps_round4_regression.sql:219 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin perform public.decide_shift_swap(v_req, true, null); fails := fails || coalesce('[S13 worker approved own swap] ', '[worker_gaps_round4_regression.sql:222 failure (message had a NULL part)]'); exception when others then null; end;

  -- C1: before the colleague answers, the manager neither sees nor can decide it
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.list_shift_swap_requests('pending') l where l.id = v_req) then fails := fails || coalesce('[C1 manager sees unanswered request] ', '[worker_gaps_round4_regression.sql:226 failure (message had a NULL part)]'); end if;
  begin perform public.decide_shift_swap(v_req, true, null); fails := fails || coalesce('[C2 manager approved before colleague] ', '[worker_gaps_round4_regression.sql:227 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_not_pending%' then fails := fails || coalesce('[C2 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:228 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);
  -- C3: only the named colleague answers
  begin perform public.worker_mobile_answer_swap(v_tok, v_req, true, null); fails := fails || coalesce('[C3 requester answered] ', '[worker_gaps_round4_regression.sql:231 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_not_found%' then fails := fails || coalesce('[C3 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:232 failure (message had a NULL part)]'); end if; end;
  -- C4: the colleague accepts → with the managers, who are told; the requester gets an app notice and a queued text
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_j := public.worker_mobile_answer_swap(v_tok2s, v_req, true, null);
  if v_j->>'status' is distinct from 'pending_manager' or (select status from public.shift_swap_requests where id = v_req) is distinct from 'pending_manager'
     or (select colleague_answered_at from public.shift_swap_requests where id = v_req) is null then fails := fails || coalesce('[C4 ' || v_j::text || '] ', '[worker_gaps_round4_regression.sql:237 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.notifications where user_id = v_mgr) <> v_n + 1 then fails := fails || coalesce('[C5 managers not told on accept] ', '[worker_gaps_round4_regression.sql:238 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications where user_id = v_wu and title = 'Shift swap accepted') then fails := fails || coalesce('[C6 requester not told] ', '[worker_gaps_round4_regression.sql:239 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'colleague_accepted' and employee_id = v_emp and channel = 'sms'
                  and status = 'pending' and recipient = '+61400000001' and message not like '%Swap Client%')
     or not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'colleague_accepted' and employee_id = v_emp and channel = 'in_app' and status = 'sent') then
    fails := fails || coalesce('[C7 accept notices ' || coalesce((select jsonb_agg(to_jsonb(n))::text from public.shift_swap_notices n where n.request_id = v_req), 'none') || '] ', '[worker_gaps_round4_regression.sql:243 failure (message had a NULL part)]');
  end if;
  begin perform public.worker_mobile_answer_swap(v_tok2s, v_req, false, null); fails := fails || coalesce('[C8 answered twice] ', '[worker_gaps_round4_regression.sql:245 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_not_pending%' then fails := fails || coalesce('[C8 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:246 failure (message had a NULL part)]'); end if; end;

  -- S14: now the manager sees it, with no blocker; decline needs a reason
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select l.blocker into v_s from public.list_shift_swap_requests('pending') l where l.id = v_req;
  if not found then fails := fails || coalesce('[S14 accepted request not listed] ', '[worker_gaps_round4_regression.sql:251 failure (message had a NULL part)]'); end if;
  if v_s is not null then fails := fails || coalesce('[S14 blocker ' || v_s || '] ', '[worker_gaps_round4_regression.sql:252 failure (message had a NULL part)]'); end if;
  begin perform public.decide_shift_swap(v_req, false, ''); fails := fails || coalesce('[S15 empty decline accepted] ', '[worker_gaps_round4_regression.sql:253 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%reason_required%' then fails := fails || coalesce('[S15 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:254 failure (message had a NULL part)]'); end if; end;

  -- S16: approval swaps both shifts and tells both workers: app notices, a text to Alice, none to Ben (opted out)
  select count(*) into v_n from public.notifications where user_id in (v_wu, v_wu2) and title = 'Shift swap approved';
  v_j := public.decide_shift_swap(v_req, true, null);
  select count(*) into v_n2 from public.notifications where user_id in (v_wu, v_wu2) and title = 'Shift swap approved';
  if (select employee_id from public.client_shifts where id = v_sh1) is distinct from v_emp2
     or (select employee_id from public.client_shifts where id = v_sh2) is distinct from v_emp then
    fails := fails || coalesce('[S16 roster not swapped] ', '[worker_gaps_round4_regression.sql:262 failure (message had a NULL part)]');
  end if;
  if v_n2 <> v_n + 2 then fails := fails || coalesce('[S17 workers not both notified] ', '[worker_gaps_round4_regression.sql:264 failure (message had a NULL part)]'); end if;
  if (v_j->>'sms_queued')::int is distinct from 1
     or not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'approved' and employee_id = v_emp and channel = 'sms' and status = 'pending')
     or not exists (select 1 from public.shift_swap_notices where request_id = v_req and event = 'approved' and employee_id = v_emp2 and channel = 'sms'
                     and status = 'suppressed' and detail like '%turned%off%') then
    fails := fails || coalesce('[N1 approval texts ' || v_j::text || '] ', '[worker_gaps_round4_regression.sql:269 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.list_shift_swap_requests('recent') l where l.id = v_req and jsonb_array_length(l.notices) >= 4) then
    fails := fails || coalesce('[N2 recent outcomes missing notices] ', '[worker_gaps_round4_regression.sql:272 failure (message had a NULL part)]');
  end if;
  begin perform public.decide_shift_swap(v_req, true, null); fails := fails || coalesce('[S18 decided twice] ', '[worker_gaps_round4_regression.sql:274 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_not_pending%' then fails := fails || coalesce('[S18 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:275 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);

  -- N3: the SMS queue is the edge function's alone; a Twilio failure stays visible, never "sent"
  if has_function_privilege('authenticated', 'public.shift_swap_pending_sms(integer)', 'execute')
     or has_function_privilege('anon', 'public.record_shift_swap_sms(uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_shift_swap_sms(uuid,text,text)', 'execute') then
    fails := fails || coalesce('[N3 SMS queue callable by clients] ', '[worker_gaps_round4_regression.sql:282 failure (message had a NULL part)]');
  end if;
  select n.id into v_x from public.shift_swap_notices n where n.request_id = v_req and n.event = 'approved' and n.channel = 'sms' and n.status = 'pending';
  for i in 1..3 loop
    perform 1 from public.shift_swap_pending_sms(200);
    perform public.record_shift_swap_sms(v_x, 'pending', 'not_configured');
  end loop;
  if (select status || '|' || detail from public.shift_swap_notices where id = v_x) is distinct from 'failed|not_configured' then
    fails := fails || coalesce('[N4 Twilio missing ' || (select status || '|' || coalesce(detail, '') from public.shift_swap_notices where id = v_x) || '] ', '[worker_gaps_round4_regression.sql:290 failure (message had a NULL part)]');
  end if;

  -- S19: approval re-checks — a clash that appeared after the colleague accepted blocks it and moves nothing
  v_req2 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  -- Q3: Alice (mobile on file, texts on) is texted when asked: queued for shift-swap-sms, Ben's first
  -- name and the day/time, no client
  if not exists (select 1 from public.shift_swap_notices where request_id = v_req2 and event = 'asked' and employee_id = v_emp and channel = 'sms'
                  and status = 'pending' and recipient = '+61400000001' and message like '%Ben asked you to take ' || public._swap_shift_label(v_sh1) || '%'
                  and message like '%Reply STOP%' and message not like '%Swap Client%' and message not like '%Carter%') then
    fails := fails || coalesce('[Q3 asked text not queued ' || coalesce((select jsonb_agg(to_jsonb(n))::text from public.shift_swap_notices n where n.request_id = v_req2), 'none') || '] ', '[worker_gaps_round4_regression.sql:300 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.shift_swap_pending_sms(200) q where q.message like '%Ben asked you%') then
    fails := fails || coalesce('[Q4 asked text not claimable by shift-swap-sms] ', '[worker_gaps_round4_regression.sql:303 failure (message had a NULL part)]');
  end if;
  perform public.worker_mobile_answer_swap(v_tok, v_req2, true, null);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client3, v_emp, v_d, '11:00', '12:00', 'scheduled') returning id into v_clash;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.decide_shift_swap(v_req2, true, null); fails := fails || coalesce('[S19 clash approved] ', '[worker_gaps_round4_regression.sql:309 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_blocked%' then fails := fails || coalesce('[S19 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:310 failure (message had a NULL part)]'); end if; end;
  if (select employee_id from public.client_shifts where id = v_sh1) is distinct from v_emp2 then fails := fails || coalesce('[S20 moved on refusal] ', '[worker_gaps_round4_regression.sql:311 failure (message had a NULL part)]'); end if;
  v_j := public.decide_shift_swap(v_req2, false, 'Alice is already rostered then');
  if not exists (select 1 from public.notifications where user_id = v_wu2 and title = 'Shift swap declined' and message like '%already rostered%') then
    fails := fails || coalesce('[S21 decline not told] ', '[worker_gaps_round4_regression.sql:314 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.shift_swap_notices where request_id = v_req2 and event = 'declined' and employee_id = v_emp and channel = 'sms' and status = 'pending') then
    fails := fails || coalesce('[N5 decline text not queued] ', '[worker_gaps_round4_regression.sql:317 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);

  -- C9: the colleague's accept re-checks too — the clash blocks it, nothing changes
  update public.client_shifts set status = 'cancelled' where id = v_clash;
  -- Q5: no mobile on the colleague's file → a 'no_contact' text row, never pending or sent
  update public.employees set phone = null where id = v_emp;
  v_req3 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  update public.employees set phone = '+61400000001' where id = v_emp;
  if not exists (select 1 from public.shift_swap_notices where request_id = v_req3 and event = 'asked' and employee_id = v_emp and channel = 'sms'
                  and status = 'no_contact' and recipient is null) then
    fails := fails || coalesce('[Q5 no-mobile colleague ' || coalesce((select jsonb_agg(to_jsonb(n))::text from public.shift_swap_notices n where n.request_id = v_req3), 'none') || '] ', '[worker_gaps_round4_regression.sql:329 failure (message had a NULL part)]');
  end if;
  update public.client_shifts set status = 'scheduled' where id = v_clash;
  begin perform public.worker_mobile_answer_swap(v_tok, v_req3, true, null); fails := fails || coalesce('[C9 clash accepted by colleague] ', '[worker_gaps_round4_regression.sql:332 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%swap_blocked%' then fails := fails || coalesce('[C9 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:333 failure (message had a NULL part)]'); end if; end;
  if (select status from public.shift_swap_requests where id = v_req3) is distinct from 'pending_colleague' then fails := fails || coalesce('[C10 status moved on refusal] ', '[worker_gaps_round4_regression.sql:334 failure (message had a NULL part)]'); end if;
  -- C11: the colleague declines: it ends, the requester keeps the shift and is told (Ben opted out of texts)
  v_j := public.worker_mobile_answer_swap(v_tok, v_req3, false, 'Already working then');
  if (select status || '|' || colleague_reason from public.shift_swap_requests where id = v_req3) is distinct from 'colleague_declined|Already working then' then
    fails := fails || coalesce('[C11 decline not recorded] ', '[worker_gaps_round4_regression.sql:338 failure (message had a NULL part)]');
  end if;
  if (select employee_id from public.client_shifts where id = v_sh1) is distinct from v_emp2 then fails := fails || coalesce('[C12 decline moved the shift] ', '[worker_gaps_round4_regression.sql:340 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications where user_id = v_wu2 and title = 'Shift swap declined' and message like '%Already working then%')
     or not exists (select 1 from public.shift_swap_notices where request_id = v_req3 and event = 'colleague_declined' and employee_id = v_emp2 and channel = 'sms' and status = 'suppressed') then
    fails := fails || coalesce('[C13 requester not told of the decline] ', '[worker_gaps_round4_regression.sql:343 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.list_shift_swap_requests(null) l where l.id = v_req3) then fails := fails || coalesce('[C14 manager sees a request the colleague declined] ', '[worker_gaps_round4_regression.sql:346 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- S22: the requester can cancel at either pending stage, the colleague can't
  update public.client_shifts set status = 'cancelled' where id = v_clash;
  v_req2 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  begin perform public.worker_mobile_cancel_swap(v_tok, v_req2); fails := fails || coalesce('[S22 colleague cancelled] ', '[worker_gaps_round4_regression.sql:352 failure (message had a NULL part)]'); exception when others then null; end;
  perform public.worker_mobile_cancel_swap(v_tok2s, v_req2);
  if (select status from public.shift_swap_requests where id = v_req2) is distinct from 'cancelled' then fails := fails || coalesce('[S23 not cancelled] ', '[worker_gaps_round4_regression.sql:354 failure (message had a NULL part)]'); end if;
  v_req2 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  perform public.worker_mobile_answer_swap(v_tok, v_req2, true, null);
  perform public.worker_mobile_cancel_swap(v_tok2s, v_req2);
  if (select status from public.shift_swap_requests where id = v_req2) is distinct from 'cancelled' then fails := fails || coalesce('[S24 not cancelled at the manager stage] ', '[worker_gaps_round4_regression.sql:358 failure (message had a NULL part)]'); end if;

  -- ── Decision 4: auditors read worker uploads (read-only) ────────────────────────────────────────
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_t, 'auditor-portal', true), (v_t, 'compliance-docs', true), (v_t2, 'auditor-portal', true), (v_t2, 'compliance-docs', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_aud := gen_random_uuid(); v_aud2 := gen_random_uuid(); v_aud3 := gen_random_uuid(); v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'g4a-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_aud, v_aud2, v_aud3, v_admin]) u;
  -- v_aud: live assignment on Harbour Care; v_aud2: on the other tenant; v_aud3: Harbour Care's tenant
  -- stamp but no assignment.
  insert into public.profiles (id, tenant_id, full_name) values (v_aud, v_t, 'Audrey Auditor'), (v_aud2, v_t2, 'Other Auditor'),
    (v_aud3, v_t, 'Unassigned Auditor'), (v_admin, v_t, 'Harbour Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_aud, 'auditor'), (v_aud2, 'auditor'), (v_aud3, 'auditor'), (v_admin, 'company_admin') on conflict do nothing;
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_t, v_admin, 'active', v_admin, now()), (v_aud2, v_t2, v_admin, 'active', v_admin, now());
  -- a second, unverified worker upload
  v_path := v_t || '/' || v_emp || '/worker-uploads/2-visa.pdf';
  insert into storage.objects (bucket_id, name) values ('worker-documents', v_path);
  v_x := public.worker_mobile_add_document(v_tok, 'visa', 'Visa', v_path, 'application/pdf', 1000, null, null, null);
  insert into public.applicants (tenant_id, name, email) values (v_t, 'Casey Candidate', 'casey-g4@example.test');

  -- AU1: the assigned auditor lists the worker's documents and opens one; the open is logged
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.list_employee_documents_for_auditor(v_emp) l where l.id in (v_doc, v_x) and l.has_file;
  if v_n <> 2 then fails := fails || coalesce('[AU1 auditor list ' || v_n || '] ', '[worker_gaps_round4_regression.sql:385 failure (message had a NULL part)]'); end if;
  v_j := public.auditor_open_worker_document(v_x);
  if v_j->>'tenant_id' is distinct from v_t::text or v_j->>'file_bucket' is distinct from 'worker-documents' then fails := fails || coalesce('[AU2 open ' || coalesce(v_j::text, 'null') || '] ', '[worker_gaps_round4_regression.sql:387 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where tenant_id = v_t and user_id = v_aud and action = 'auditor_document_opened'
                  and entity_type = 'document_compliance' and entity_id = v_x and new_data->>'bucket' = 'worker-documents') then
    fails := fails || coalesce('[AU3 open not logged] ', '[worker_gaps_round4_regression.sql:390 failure (message had a NULL part)]');
  end if;
  -- AU4: still read-only — no tick-off, no direct write, no storage write, no forged open entry
  begin perform public.verify_document_compliance(v_x); fails := fails || coalesce('[AU4 auditor ticked off] ', '[worker_gaps_round4_regression.sql:393 failure (message had a NULL part)]'); exception when others then null; end;
  execute 'set local role authenticated';
  begin
    update public.document_compliance set status = 'valid' where id = v_x;
    v_ok := true;
  exception when others then v_ok := false; end;
  if v_ok then fails := fails || coalesce('[AU5 auditor updated document_compliance] ', '[worker_gaps_round4_regression.sql:399 failure (message had a NULL part)]'); end if;
  begin
    insert into storage.objects (bucket_id, name) values ('worker-documents', v_t || '/' || v_emp || '/worker-uploads/9-auditor.pdf');
    v_ok := true;
  exception when others then v_ok := false; end;
  if v_ok then fails := fails || coalesce('[AU6 auditor wrote to worker-documents] ', '[worker_gaps_round4_regression.sql:404 failure (message had a NULL part)]'); end if;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (v_t, v_aud, 'auditor_document_opened', 'document_compliance', v_doc);
    v_ok := true;
  exception when others then v_ok := false; end;
  if v_ok then fails := fails || coalesce('[AU7 auditor forged an open entry] ', '[worker_gaps_round4_regression.sql:409 failure (message had a NULL part)]'); end if;
  -- AU8: job applicants stay out of reach (earlier owner decision)
  begin
    select count(*) into v_n from public.applicants where tenant_id = v_t;
  exception when others then v_n := 0; end;
  execute 'reset role';
  if v_n > 0 then fails := fails || coalesce('[AU8 auditor reads applicants] ', '[worker_gaps_round4_regression.sql:415 failure (message had a NULL part)]'); end if;
  if (select status from public.document_compliance where id = v_x) is distinct from 'pending_review' or (select verified_at from public.document_compliance where id = v_x) is not null then
    fails := fails || coalesce('[AU9 auditor changed the document] ', '[worker_gaps_round4_regression.sql:417 failure (message had a NULL part)]');
  end if;

  -- AU10: an auditor on another tenant, or with no live assignment, is refused (and nothing is logged)
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud2, 'role', 'authenticated')::text, true);
  begin perform public.auditor_open_worker_document(v_x); fails := fails || coalesce('[AU10 other-tenant auditor opened] ', '[worker_gaps_round4_regression.sql:422 failure (message had a NULL part)]'); exception when others then null; end;
  begin perform 1 from public.list_employee_documents_for_auditor(v_emp); fails := fails || coalesce('[AU11 other-tenant auditor listed] ', '[worker_gaps_round4_regression.sql:423 failure (message had a NULL part)]'); exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud3, 'role', 'authenticated')::text, true);
  begin perform public.auditor_open_worker_document(v_x); fails := fails || coalesce('[AU12 unassigned auditor opened] ', '[worker_gaps_round4_regression.sql:425 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%no live audit assignment%' then fails := fails || coalesce('[AU12 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:426 failure (message had a NULL part)]'); end if; end;
  begin perform 1 from public.list_employee_documents_for_auditor(v_emp); fails := fails || coalesce('[AU13 unassigned auditor listed] ', '[worker_gaps_round4_regression.sql:427 failure (message had a NULL part)]'); exception when others then null; end;
  -- AU14: module off ends it at once
  perform set_config('request.jwt.claims', '', true);
  update public.tenant_modules set is_enabled = false where tenant_id = v_t and module_id = 'auditor-portal';
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.auditor_open_worker_document(v_x); fails := fails || coalesce('[AU14 opened with the module off] ', '[worker_gaps_round4_regression.sql:432 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%auditor_portal_not_enabled%' then fails := fails || coalesce('[AU14 ' || sqlerrm || '] ', '[worker_gaps_round4_regression.sql:433 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);
  if (select count(*) from public.audit_logs where action = 'auditor_document_opened' and entity_id = v_x) <> 1 then
    fails := fails || coalesce('[AU15 refused opens were logged] ', '[worker_gaps_round4_regression.sql:436 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.auditor_open_worker_document(uuid)', 'execute')
     or has_function_privilege('anon', 'public.list_employee_documents_for_auditor(uuid)', 'execute') then
    fails := fails || coalesce('[AU16 auditor document reads callable by anon] ', '[worker_gaps_round4_regression.sql:440 failure (message had a NULL part)]');
  end if;

  -- V1: everything that validates a phone session is VOLATILE
  select string_agg(p.proname, ', ') into v_s from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile <> 'v' and p.proname <> 'worker_mobile_validate_session'
     and (p.prosrc like '%worker_mobile_validate_session%' or p.prosrc like '%_worker_mobile_user%')
     and p.proname in ('worker_mobile_answer_swap', 'worker_mobile_request_swap', 'worker_mobile_cancel_swap', 'worker_mobile_get_swaps',
                       'worker_mobile_get_profile', 'worker_mobile_add_document', 'worker_mobile_swap_colleagues', 'worker_mobile_swap_return_options');
  if v_s is not null then fails := fails || coalesce('[V1 not volatile: ' || v_s || '] ', '[worker_gaps_round4_regression.sql:449 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.shift_swap_notices'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[A2 auditor block missing on shift_swap_notices] ', '[worker_gaps_round4_regression.sql:451 failure (message had a NULL part)]');
  end if;

  if not exists (select 1 from pg_trigger where tgrelid = 'public.shift_swap_requests'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[A1 auditor block missing] ', '[worker_gaps_round4_regression.sql:455 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'worker gaps round 4 regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'PASS worker gaps round 4 regression (documents in worker-documents, payslip branding, colleague-accepted shift swaps, swap notices, colleague texted when asked, auditors read worker uploads read-only)';
end $$;

rollback;
