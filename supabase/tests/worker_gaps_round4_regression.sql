-- Worker gaps round 4 (20261002040000 / 040100 / 040200): the worker files an "Other document" from
-- the phone (G5), pay slips get the provider's branding through _tenant_branding (G10), and shift
-- swaps requested on the phone and decided by a manager (G21).

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_emp uuid; v_emp2 uuid; v_emp3 uuid; v_wu uuid; v_wu2 uuid; v_mgr uuid; v_tok text; v_tok2 uuid; v_tok2s text;
  v_path text; v_doc uuid; v_j jsonb; v_n int; v_n2 int; v_s text; v_client uuid; v_sh1 uuid; v_sh2 uuid; v_sh3 uuid; v_sh4 uuid;
  v_req uuid; v_req2 uuid; v_client2 uuid; v_client3 uuid; v_d date := current_date + 5;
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
    fails := fails || '[D1 add_document callable by clients] ';
  end if;

  v_path := v_t || '/' || v_emp || '/worker-uploads/1-licence.pdf';
  -- D2: refused when the file isn't in storage
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null, current_date + 400, null);
    fails := fails || '[D2 missing file accepted] ';
  exception when others then if sqlerrm not like '%file_not_uploaded%' then fails := fails || '[D2 ' || sqlerrm || '] '; end if; end;
  insert into storage.objects (bucket_id, name) values ('compliance-docs', v_path);
  -- D3: another worker's folder, a bad type, an oversize file are refused
  begin
    perform public.worker_mobile_add_document(v_tok2s, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || '[D3 other folder accepted] ';
  exception when others then if sqlerrm not like '%invalid_file_path%' then fails := fails || '[D3 ' || sqlerrm || '] '; end if; end;
  begin
    perform public.worker_mobile_add_document(v_tok, 'worker_screening', 'Screening', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || '[D4 screening type accepted] ';
  exception when others then if sqlerrm not like '%invalid_document_type%' then fails := fails || '[D4 ' || sqlerrm || '] '; end if; end;
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 11 * 1024 * 1024, null, null, null);
    fails := fails || '[D5 oversize accepted] ';
  exception when others then if sqlerrm not like '%invalid_file_size%' then fails := fails || '[D5 ' || sqlerrm || '] '; end if; end;

  -- D6: filed as pending review, never blocking, the AI read only fills what the worker left blank; managers told
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_doc := public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Driver licence', v_path, 'application/pdf', 1000, null,
                                             current_date + 400, jsonb_build_object('expiry_date', (current_date + 999)::text, 'issue_date', (current_date - 30)::text));
  select count(*) into v_n2 from public.notifications where user_id = v_mgr and link like '/hr/employees/%documents';
  if not exists (select 1 from public.document_compliance where id = v_doc and status = 'pending_review' and blocks_shifts = false
                 and source = 'worker_mobile' and expiry_date = current_date + 400 and issued_date = current_date - 30 and verified_at is null) then
    fails := fails || '[D6 row ' || coalesce((select row_to_json(d)::text from public.document_compliance d where d.id = v_doc), 'null') || '] ';
  end if;
  if v_n2 < 1 then fails := fails || '[D7 managers not told] '; end if;
  if public.worker_compliance_gap(v_emp, current_date) is not null then fails := fails || '[D8 upload blocks shifts] '; end if;
  -- D9: the same file can't be filed twice
  begin
    perform public.worker_mobile_add_document(v_tok, 'drivers_licence', 'Again', v_path, 'application/pdf', 1000, null, null, null);
    fails := fails || '[D9 duplicate accepted] ';
  exception when others then if sqlerrm not like '%file_already_filed%' then fails := fails || '[D9 ' || sqlerrm || '] '; end if; end;

  -- D10: the phone's employee file shows it with its state
  v_j := public.worker_mobile_get_profile(v_tok);
  select d into v_j from jsonb_array_elements(v_j->'documents') d where d->>'id' = v_doc::text;
  if v_j is null or (v_j->>'verified')::boolean or v_j->>'source' is distinct from 'worker_mobile' or not (v_j->>'has_file')::boolean then
    fails := fails || '[D10 profile ' || coalesce(v_j::text, 'null') || '] ';
  end if;

  -- D11: workers can't tick off; a manager can, and it becomes valid
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.verify_document_compliance(v_doc);
    fails := fails || '[D11 worker verified own doc] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.verify_document_compliance(v_doc);
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.document_compliance where id = v_doc and status = 'valid' and verified_by = v_mgr) then fails := fails || '[D12 not verified] '; end if;

  -- ── G10 ────────────────────────────────────────────────────────────────────────────────────────
  if has_function_privilege('authenticated', 'public._tenant_branding(uuid)', 'execute') or has_function_privilege('anon', 'public._tenant_branding(uuid)', 'execute') then
    fails := fails || '[B1 _tenant_branding callable by clients] ';
  end if;
  insert into public.invoice_settings (tenant_id, logo_url) values (v_t, 'https://cdn.example.test/logo.png')
    on conflict (tenant_id) do update set logo_url = excluded.logo_url;
  v_j := public._tenant_branding(v_t);
  if v_j->>'logo_url' is distinct from 'https://cdn.example.test/logo.png' or (v_j->>'verified')::boolean then fails := fails || '[B2 ' || v_j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.get_tenant_branding() is distinct from public._tenant_branding(v_t) then fails := fails || '[B3 get_tenant_branding changed] '; end if;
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
  if exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp2) then fails := fails || '[S1 busy colleague offered] '; end if;
  begin
    perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, null, null);
    fails := fails || '[S2 clash accepted] ';
  exception when others then if sqlerrm not like '%isn''t available%' then fails := fails || '[S2 ' || sqlerrm || '] '; end if; end;
  update public.client_shifts set status = 'cancelled' where id = v_sh3;
  if not exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp2) then fails := fails || '[S3 free colleague missing] '; end if;
  if exists (select 1 from public.worker_mobile_swap_colleagues(v_tok, v_sh1) c where c.employee_id = v_emp3) then fails := fails || '[S4 other tenant offered] '; end if;

  -- S5: past shifts, other people's shifts and other tenants' workers are refused
  begin perform public.worker_mobile_request_swap(v_tok, v_sh4, v_emp2, null, null); fails := fails || '[S5 past shift accepted] ';
  exception when others then if sqlerrm not like '%shift_not_swappable%' then fails := fails || '[S5 ' || sqlerrm || '] '; end if; end;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh2, v_emp2, null, null); fails := fails || '[S6 someone else''s shift accepted] ';
  exception when others then null; end;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp3, null, null); fails := fails || '[S7 other tenant accepted] ';
  exception when others then if sqlerrm not like '%colleague_not_found%' then fails := fails || '[S7 ' || sqlerrm || '] '; end if; end;

  -- S8: the return options are the colleague's swappable shifts
  if not exists (select 1 from public.worker_mobile_swap_return_options(v_tok, v_sh1, v_emp2) o where o.shift_id = v_sh2) then fails := fails || '[S8 return option missing] '; end if;

  -- S9: a two-way request: pending, managers and colleague told, a second request for the same shift refused
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_wu2);
  v_req := public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, v_sh2, 'Family thing');
  select count(*) into v_n2 from public.notifications where user_id in (v_mgr, v_wu2);
  if v_n2 < v_n + 2 then fails := fails || '[S9 not notified ' || v_n || '/' || v_n2 || '] '; end if;
  begin perform public.worker_mobile_request_swap(v_tok, v_sh1, v_emp2, null, null); fails := fails || '[S10 double request accepted] ';
  exception when others then if sqlerrm not like '%swap_already_pending%' then fails := fails || '[S10 ' || sqlerrm || '] '; end if; end;
  v_j := public.worker_mobile_get_swaps(v_tok2s);
  if jsonb_array_length(v_j) <> 1 or (v_j->0->>'mine')::boolean or v_j->0->>'other_name' is distinct from 'Alice Johnson' then fails := fails || '[S11 colleague view ' || v_j::text || '] '; end if;

  -- S12: workers can't read others' requests or write the table directly; can't decide
  if has_table_privilege('authenticated', 'public.shift_swap_requests', 'insert') or has_table_privilege('authenticated', 'public.shift_swap_requests', 'update') then
    fails := fails || '[S12 direct writes granted] ';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin perform public.decide_shift_swap(v_req, true, null); fails := fails || '[S13 worker approved own swap] '; exception when others then null; end;

  -- S14: manager sees it with no blocker, decline needs a reason
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select l.blocker into v_s from public.list_shift_swap_requests('pending') l where l.id = v_req;
  if v_s is not null then fails := fails || '[S14 blocker ' || v_s || '] '; end if;
  begin perform public.decide_shift_swap(v_req, false, ''); fails := fails || '[S15 empty decline accepted] ';
  exception when others then if sqlerrm not like '%reason_required%' then fails := fails || '[S15 ' || sqlerrm || '] '; end if; end;

  -- S16: approval swaps both shifts in the roster and notifies both workers
  select count(*) into v_n from public.notifications where user_id in (v_wu, v_wu2) and title = 'Shift swap approved';
  v_j := public.decide_shift_swap(v_req, true, null);
  select count(*) into v_n2 from public.notifications where user_id in (v_wu, v_wu2) and title = 'Shift swap approved';
  if (select employee_id from public.client_shifts where id = v_sh1) is distinct from v_emp2
     or (select employee_id from public.client_shifts where id = v_sh2) is distinct from v_emp then
    fails := fails || '[S16 roster not swapped] ';
  end if;
  if v_n2 <> v_n + 2 then fails := fails || '[S17 workers not both notified] '; end if;
  begin perform public.decide_shift_swap(v_req, true, null); fails := fails || '[S18 decided twice] ';
  exception when others then if sqlerrm not like '%swap_not_pending%' then fails := fails || '[S18 ' || sqlerrm || '] '; end if; end;

  -- S19: approval re-checks — a clash that appeared after the request blocks it and moves nothing
  perform set_config('request.jwt.claims', '', true);
  v_req2 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_client3, v_emp, v_d, '11:00', '12:00', 'scheduled');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.decide_shift_swap(v_req2, true, null); fails := fails || '[S19 clash approved] ';
  exception when others then if sqlerrm not like '%swap_blocked%' then fails := fails || '[S19 ' || sqlerrm || '] '; end if; end;
  if (select employee_id from public.client_shifts where id = v_sh1) is distinct from v_emp2 then fails := fails || '[S20 moved on refusal] '; end if;
  v_j := public.decide_shift_swap(v_req2, false, 'Alice is already rostered then');
  if not exists (select 1 from public.notifications where user_id = v_wu2 and title = 'Shift swap declined' and message like '%already rostered%') then
    fails := fails || '[S21 decline not told] ';
  end if;
  perform set_config('request.jwt.claims', '', true);

  -- S22: the requester can cancel a pending request, the colleague can't
  update public.client_shifts set status = 'cancelled' where employee_id = v_emp and shift_date = v_d and start_time = '11:00';
  v_req2 := public.worker_mobile_request_swap(v_tok2s, v_sh1, v_emp, null, null);
  begin perform public.worker_mobile_cancel_swap(v_tok, v_req2); fails := fails || '[S22 colleague cancelled] '; exception when others then null; end;
  perform public.worker_mobile_cancel_swap(v_tok2s, v_req2);
  if (select status from public.shift_swap_requests where id = v_req2) <> 'cancelled' then fails := fails || '[S23 not cancelled] '; end if;

  if not exists (select 1 from pg_trigger where tgrelid = 'public.shift_swap_requests'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || '[A1 auditor block missing] ';
  end if;

  if fails <> '' then raise exception 'worker gaps round 4 regression FAILED: %', fails; end if;
  raise notice 'PASS worker gaps round 4 regression (documents, payslip branding, shift swaps)';
end $$;

rollback;
