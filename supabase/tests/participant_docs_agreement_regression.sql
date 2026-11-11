-- Participant & family round 3 (20261002030000, 20261002030100): documents shared with the participant and the
-- signed-link gate, "request a copy" and statement re-send requests, accepting the service agreement
-- in the app (prices shown for every funding route; a recorded legal nominee may sign; legal name only),
-- and the participant nominating a family contact for staff approval.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_part uuid; v_mgr uuid; v_coord uuid; v_full uuid; v_care uuid; v_other uuid;
  v_c uuid; v_c2 uuid; f_full uuid; f_care uuid;
  d1 uuid; d2 uuid; d3 uuid; d4 uuid; d5 uuid;
  a1 uuid; a2 uuid; a3 uuid; ln1 uuid; r1 uuid; n1 uuid; n2 uuid; f_staff uuid;
  v_j jsonb; v_n int; v_s text; v_month date; fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'pda-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Care', 'pdb-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_part := gen_random_uuid(); v_mgr := gen_random_uuid(); v_coord := gen_random_uuid(); v_full := gen_random_uuid();
  v_care := gen_random_uuid(); v_other := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pda-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'
    from unnest(array[v_part, v_mgr, v_coord, v_full, v_care, v_other]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Harbour Manager'), (v_coord, v_t, 'Grace Kim')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_coord, 'employee') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, plan_management_type, user_id)
  values (v_t, 'Sarah Mitchell', 'ndis', 'active', (select email from auth.users where id = v_part), 'self_managed', v_part) returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, user_id)
  values (v_t2, 'Other Person', 'ndis', 'active', 'self_managed', v_other) returning id into v_c2;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_coord, v_c, true);
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'full@x.test', 'Karen Mitchell', 'Mother', true, v_full) returning id into f_full;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'care@x.test', 'Ben Mitchell', 'Brother', true, v_care) returning id into f_care;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_set_family_access(f_full, 'full');
  perform public.mportal_set_family_access(f_care, 'care');

  perform set_config('request.jwt.claims', '', true);
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status)
  values (v_t, v_c, 'NDIS plan 2026.pdf', 'client-docs/' || v_t || '/' || v_c || '/1-plan.pdf', 'general', 'uploaded') returning id into d1;
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status)
  values (v_t, v_c, 'Pending Upload', '', 'general', 'requested') returning id into d2;
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status, shared_with_client)
  values (v_t2, v_c2, 'Other plan.pdf', 'client-docs/' || v_t2 || '/' || v_c2 || '/1.pdf', 'general', 'uploaded', true) returning id into d3;
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status)
  values (v_t, v_c, 'Care plan.pdf', 'client-docs/' || v_t || '/' || v_c || '/2-care.pdf', 'general', 'uploaded') returning id into d4;
  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status)
  values (v_t, v_c, 'Wrong folder.pdf', 'client-docs/' || v_t2 || '/' || v_c || '/x.pdf', 'general', 'uploaded') returning id into d5;

  -- DS1: a direct insert can't arrive shared; a direct update can't share.
  if coalesce((select shared_with_client from public.client_documents where id = d3), true) then fails := fails || coalesce('[DS1 insert arrived shared] ', '[participant_docs_agreement_regression.sql:54 failure (message had a NULL part)]'); end if;
  begin update public.client_documents set shared_with_client = true where id = d1; fails := fails || coalesce('[DS1 direct share] ', '[participant_docs_agreement_regression.sql:55 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'use_staff_set_document_shared' then fails := fails || coalesce('[DS1 ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:56 failure (message had a NULL part)]'); end if; end;

  -- DS2: the participant, a family contact and staff of another tenant cannot share.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_document_shared(d1, true); fails := fails || coalesce('[DS2 participant shared] ', '[participant_docs_agreement_regression.sql:60 failure (message had a NULL part)]'); exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_document_shared(d1, true); fails := fails || coalesce('[DS2 other tenant shared] ', '[participant_docs_agreement_regression.sql:62 failure (message had a NULL part)]'); exception when others then null; end;

  -- DS3: the assigned coordinator shares; participant + full-access contact are told, care-only isn't.
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  v_j := public.staff_set_document_shared(d1, true);
  if not coalesce((v_j->>'shared')::boolean, false) then fails := fails || coalesce('[DS3 ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:67 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where title = 'New document in your app' and user_id = any(array[v_part, v_full]);
  if v_n <> 2 then fails := fails || coalesce('[DS3 told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:69 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where title = 'New document in your app' and user_id = v_care;
  if v_n <> 0 then fails := fails || coalesce('[DS3 care-only told] ', '[participant_docs_agreement_regression.sql:71 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = d1 and action = 'client_document_shared';
  if v_n <> 1 then fails := fails || coalesce('[DS3 audit ' || v_n || '] ', '[participant_docs_agreement_regression.sql:73 failure (message had a NULL part)]'); end if;
  -- DS4: placeholders and files outside the participant's folder are never shareable.
  begin perform public.staff_set_document_shared(d2, true); fails := fails || coalesce('[DS4 placeholder] ', '[participant_docs_agreement_regression.sql:75 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'document_not_shareable' then fails := fails || coalesce('[DS4 ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:76 failure (message had a NULL part)]'); end if; end;
  begin perform public.staff_set_document_shared(d5, true); fails := fails || coalesce('[DS4 wrong folder] ', '[participant_docs_agreement_regression.sql:77 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'document_not_shareable' then fails := fails || coalesce('[DS4b ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:78 failure (message had a NULL part)]'); end if; end;

  -- DOC1: what each viewer sees.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if jsonb_array_length(v_j->'documents') is distinct from 1 or v_j->'documents'->0->>'id' is distinct from d1::text then fails := fails || coalesce('[DOC1 participant ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:83 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if jsonb_array_length(v_j->'documents') is distinct from 1 then fails := fails || coalesce('[DOC1 full family] ', '[participant_docs_agreement_regression.sql:86 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if coalesce((v_j->>'allowed')::boolean, true) or v_j ? 'documents' then fails := fails || coalesce('[DOC1 care-only sees documents] ', '[participant_docs_agreement_regression.sql:89 failure (message had a NULL part)]'); end if;

  -- DOC2: the signed-link gate.
  begin perform public.mportal_document_access(d1); fails := fails || coalesce('[DOC2 care-only opened] ', '[participant_docs_agreement_regression.sql:92 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[DOC2c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:93 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_document_access(d1);
  if v_j->>'path' is distinct from 'client-docs/' || v_t || '/' || v_c || '/1-plan.pdf' then fails := fails || coalesce('[DOC2 path ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:96 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = d1 and action = 'client_document_opened_in_app' and user_id = v_part;
  if v_n <> 1 then fails := fails || coalesce('[DOC2 audit ' || v_n || '] ', '[participant_docs_agreement_regression.sql:98 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_document_access(d4); fails := fails || coalesce('[DOC2 unshared opened] ', '[participant_docs_agreement_regression.sql:99 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || coalesce('[DOC2u ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:100 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_document_access(d3); fails := fails || coalesce('[DOC2 other participant opened] ', '[participant_docs_agreement_regression.sql:101 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || coalesce('[DOC2o ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:102 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.mportal_document_access(d1); fails := fails || coalesce('[DOC2 staff via portal gate] ', '[participant_docs_agreement_regression.sql:104 failure (message had a NULL part)]'); exception when others then null; end;

  -- RQ1: request a copy (participant / full-access family; one open request per kind).
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_document('ndis_plan', null);
  r1 := (v_j->>'id')::uuid;
  select count(*) into v_n from public.portal_requests where id = r1 and request_type = 'document_copy' and status = 'pending'
     and requester_role = 'client' and message = 'Document access — NDIS plan copy';
  if v_n <> 1 then fails := fails || coalesce('[RQ1 ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:112 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_request_document('ndis_plan', null); fails := fails || coalesce('[RQ1 duplicate] ', '[participant_docs_agreement_regression.sql:113 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'request_already_open' then fails := fails || coalesce('[RQ1d ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:114 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_document('other', '  '); fails := fails || coalesce('[RQ1 other w/o detail] ', '[participant_docs_agreement_regression.sql:115 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'details_required' then fails := fails || coalesce('[RQ1o ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:116 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_request_document('care_plan', null); fails := fails || coalesce('[RQ1 care-only requested] ', '[participant_docs_agreement_regression.sql:118 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[RQ1c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:119 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.notifications where user_id = v_coord and title like 'Document access — NDIS plan copy%';
  if v_n <> 1 then fails := fails || coalesce('[RQ1 team not told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:121 failure (message had a NULL part)]'); end if;

  -- RQ2: staff fulfil it by sharing a filed document; the requester hears.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_fulfil_document_request(r1, d4, null); fails := fails || coalesce('[RQ2 participant fulfilled] ', '[participant_docs_agreement_regression.sql:125 failure (message had a NULL part)]'); exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_fulfil_document_request(r1, d3, null); fails := fails || coalesce('[RQ2 other client doc] ', '[participant_docs_agreement_regression.sql:127 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || coalesce('[RQ2x ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:128 failure (message had a NULL part)]'); end if; end;
  v_j := public.staff_fulfil_document_request(r1, d4, null);
  if not exists (select 1 from public.client_documents where id = d4 and shared_with_client and shared_by = v_mgr) then fails := fails || coalesce('[RQ2 not shared] ', '[participant_docs_agreement_regression.sql:130 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes = 'Shared: Care plan.pdf' and reviewed_by = v_mgr) then
    fails := fails || coalesce('[RQ2 request ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:132 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your document is ready';
  if v_n <> 1 then fails := fails || coalesce('[RQ2 requester not told] ', '[participant_docs_agreement_regression.sql:135 failure (message had a NULL part)]'); end if;
  begin perform public.staff_fulfil_document_request(r1, d4, null); fails := fails || coalesce('[RQ2 twice] ', '[participant_docs_agreement_regression.sql:136 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'request_closed' then fails := fails || coalesce('[RQ2t ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:137 failure (message had a NULL part)]'); end if; end;

  -- ST1: statement re-send (needs a statement for the month; one every 10 minutes per month).
  perform set_config('request.jwt.claims', '', true);
  v_month := date_trunc('month', (now() at time zone public.tenant_tz(v_t))::date)::date;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_month, '09:00', '12:00', 'completed', 'Community access'),
         (v_t, v_c, (v_month - interval '1 month')::date, '09:00', '11:00', 'completed', 'Community access');
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_statement_resend(v_month);
  r1 := (v_j->>'id')::uuid;
  if jsonb_array_length(v_j->'rows') is distinct from 1 or v_j->>'email' is null or coalesce(v_j->>'label', '') not like 'Statement re-send — %' then fails := fails || coalesce('[ST1 ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:148 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.portal_requests where id = r1 and request_type = 'statement_resend' and status = 'pending' and requester_role = 'family') then
    fails := fails || coalesce('[ST1 row] ', '[participant_docs_agreement_regression.sql:150 failure (message had a NULL part)]');
  end if;
  begin perform public.mportal_request_statement_resend(v_month); fails := fails || coalesce('[ST1 flood] ', '[participant_docs_agreement_regression.sql:152 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'request_already_open' then fails := fails || coalesce('[ST1f ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:153 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_statement_resend((v_month - interval '5 months')::date); fails := fails || coalesce('[ST1 empty month] ', '[participant_docs_agreement_regression.sql:154 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'no_statement_for_month' then fails := fails || coalesce('[ST1e ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:155 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_statement_resend((v_month + interval '1 month')::date); fails := fails || coalesce('[ST1 future] ', '[participant_docs_agreement_regression.sql:156 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_month' then fails := fails || coalesce('[ST1m ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:157 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_request_statement_resend(v_month); fails := fails || coalesce('[ST1 care-only] ', '[participant_docs_agreement_regression.sql:159 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[ST1c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:160 failure (message had a NULL part)]'); end if; end;

  -- ST2: the outcome — queued with delivery set up auto-completes; otherwise it stays with staff.
  perform set_config('request.jwt.claims', '', true);
  perform public.statement_resend_outcome(r1, true, true, 'msg-1', null);
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes like 'Emailed to %') then fails := fails || coalesce('[ST2 auto-complete] ', '[participant_docs_agreement_regression.sql:165 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_statement_resend((v_month - interval '1 month')::date);
  r1 := (v_j->>'id')::uuid;
  perform set_config('request.jwt.claims', '', true);
  perform public.statement_resend_outcome(r1, true, false, 'msg-2', null);
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'pending' and payload->>'email_problem' = 'email_delivery_not_configured') then
    fails := fails || coalesce('[ST2 not configured closed it] ', '[participant_docs_agreement_regression.sql:172 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.notifications where user_id = v_coord and title like 'Statement re-send needs you%';
  if v_n <> 1 then fails := fails || coalesce('[ST2 team not told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:175 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_close_portal_request(r1, 'actioned', ' '); fails := fails || coalesce('[ST2 close w/o note] ', '[participant_docs_agreement_regression.sql:177 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'note_required' then fails := fails || coalesce('[ST2n ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:178 failure (message had a NULL part)]'); end if; end;
  perform public.staff_close_portal_request(r1, 'actioned', 'Posted a printed copy');
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes = 'Posted a printed copy') then fails := fails || coalesce('[ST2 close] ', '[participant_docs_agreement_regression.sql:180 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your request is done';
  if v_n <> 1 then fails := fails || coalesce('[ST2 requester not told] ', '[participant_docs_agreement_regression.sql:182 failure (message had a NULL part)]'); end if;
  begin perform public.staff_close_portal_request(r1, 'rejected', 'x'); fails := fails || coalesce('[ST2 closed twice] ', '[participant_docs_agreement_regression.sql:183 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'request_closed' then fails := fails || coalesce('[ST2t ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:184 failure (message had a NULL part)]'); end if; end;

  -- AG1: the participant accepts the sent agreement with their typed name and a confirmation.
  perform set_config('request.jwt.claims', '', true);
  insert into public.service_agreements (tenant_id, client_id, version, status, start_date, end_date, total_value, lines, sent_at)
  values (v_t, v_c, 1, 'signed', '2026-01-01', '2026-12-31', 5000, '[]', now() - interval '200 days') returning id into a1;
  insert into public.service_agreements (tenant_id, client_id, parent_id, version, status, start_date, end_date, total_value, lines, sent_at)
  values (v_t, v_c, a1, 2, 'sent', '2026-03-01', '2027-02-28', 12000,
          '[{"description":"Community access","item_code":"04_104_0125_6_1","hours":100,"unit_price":70.23,"amount":7023}]', now())
  returning id into a2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if v_j->'agreement'->>'id' is distinct from a2::text or not coalesce((v_j->>'can_sign')::boolean, false)
     or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric is distinct from 70.23 then fails := fails || coalesce('[AG1 view ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:197 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', false); fails := fails || coalesce('[AG1 no confirm] ', '[participant_docs_agreement_regression.sql:198 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'confirm_required' then fails := fails || coalesce('[AG1c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:199 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_accept_agreement(a2, 'Someone Else', true); fails := fails || coalesce('[AG1 wrong name] ', '[participant_docs_agreement_regression.sql:200 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || coalesce('[AG1n ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:201 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if coalesce((v_j->>'can_sign')::boolean, true) then fails := fails || coalesce('[AG1 family can sign] ', '[participant_docs_agreement_regression.sql:204 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', true); fails := fails || coalesce('[AG1 family signed] ', '[participant_docs_agreement_regression.sql:205 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || coalesce('[AG1f ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:206 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if coalesce((v_j->>'allowed')::boolean, true) then fails := fails || coalesce('[AG1 care-only sees agreement] ', '[participant_docs_agreement_regression.sql:209 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1","user-agent":"Phone/1.0"}', true);
  v_j := public.mportal_accept_agreement(a2, '  sarah   MITCHELL ', true);
  perform set_config('request.headers', '', true);
  if not exists (select 1 from public.service_agreements where id = a2 and status = 'signed' and signed_at is not null) then fails := fails || coalesce('[AG1 not signed] ', '[participant_docs_agreement_regression.sql:215 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.service_agreements where id = a1 and status = 'superseded') then fails := fails || coalesce('[AG1 parent not superseded] ', '[participant_docs_agreement_regression.sql:216 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.service_agreement_acceptances
   where agreement_id = a2 and accepted_by = v_part and typed_name = 'sarah MITCHELL' and ip = '203.0.113.7'
     and user_agent = 'Phone/1.0' and length(snapshot_sha256) = 64 and agreement_version = 2
     and (snapshot->'lines'->0->>'hours')::numeric = 100;
  if v_n <> 1 then fails := fails || coalesce('[AG1 acceptance record] ', '[participant_docs_agreement_regression.sql:221 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_coord and title = 'Service agreement signed — Sarah Mitchell';
  if v_n <> 1 then fails := fails || coalesce('[AG1 coordinator not told] ', '[participant_docs_agreement_regression.sql:223 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Service agreement signed — Sarah Mitchell';
  if v_n <> 1 then fails := fails || coalesce('[AG1 manager not told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:225 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', true); fails := fails || coalesce('[AG1 twice] ', '[participant_docs_agreement_regression.sql:226 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_signable' then fails := fails || coalesce('[AG1t ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:227 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);
  begin update public.service_agreement_acceptances set typed_name = 'x' where agreement_id = a2; fails := fails || coalesce('[AG1 acceptance edited] ', '[participant_docs_agreement_regression.sql:229 failure (message had a NULL part)]');
  exception when others then null; end;
  -- AG2: plan-managed participants see no dollar figures on the agreement.
  v_j := public._mportal_agreement_view(a2, false);
  if v_j->'lines'->0 ? 'unit_price' and v_j->'lines'->0->>'unit_price' is not null or v_j->>'value' is not null then fails := fails || coalesce('[AG2 money shown] ', '[participant_docs_agreement_regression.sql:233 failure (message had a NULL part)]'); end if;

  -- AG3 (20261002030100): prices are shown on the agreement to plan-managed participants too, and
  -- the stored snapshot (and so its hash) includes them.
  perform set_config('request.jwt.claims', '', true);
  update public.clients set plan_management_type = 'plan_managed', preferred_name = 'Sally' where id = v_c;
  insert into public.service_agreements (tenant_id, client_id, parent_id, version, status, start_date, end_date, total_value, lines, sent_at)
  values (v_t, v_c, a2, 3, 'sent', '2026-06-01', '2027-05-31', 14000,
          '[{"description":"Community access","item_code":"04_104_0125_6_1","hours":120,"unit_price":70.23,"amount":8427.6}]', now())
  returning id into a3;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if v_j->'agreement'->>'id' is distinct from a3::text or not coalesce((v_j->>'money_shown')::boolean, false)
     or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric is distinct from 70.23
     or (v_j->'agreement'->'lines'->0->>'amount')::numeric is distinct from 8427.6 or (v_j->'agreement'->>'value')::numeric is distinct from 14000 then
    fails := fails || coalesce('[AG3 plan-managed prices hidden ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:248 failure (message had a NULL part)]');
  end if;
  if v_j->'signer'->>'role' is distinct from 'participant' or v_j->'signer'->>'legal_name' is distinct from 'Sarah Mitchell' then fails := fails || coalesce('[AG3 signer ' || coalesce(v_j->>'signer', 'null') || '] ', '[participant_docs_agreement_regression.sql:250 failure (message had a NULL part)]'); end if;
  -- AG4: legal name only — the participant's preferred name is refused, alone or with the surname.
  begin perform public.mportal_accept_agreement(a3, 'Sally Mitchell', true); fails := fails || coalesce('[AG4 preferred name accepted] ', '[participant_docs_agreement_regression.sql:252 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || coalesce('[AG4 ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:253 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_accept_agreement(a3, 'Sally', true); fails := fails || coalesce('[AG4 preferred name alone accepted] ', '[participant_docs_agreement_regression.sql:254 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || coalesce('[AG4b ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:255 failure (message had a NULL part)]'); end if; end;

  -- LN1: only managers/admins record a legal nominee; it needs a full-access contact, a type, the
  -- nominee's legal name and an evidence note.
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'NDIA nominee letter'); fails := fails || coalesce('[LN1 coordinator marked] ', '[participant_docs_agreement_regression.sql:260 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[LN1a ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:261 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'x'); fails := fails || coalesce('[LN1 participant marked] ', '[participant_docs_agreement_regression.sql:263 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'x'); fails := fails || coalesce('[LN1 other tenant marked] ', '[participant_docs_agreement_regression.sql:266 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_care, 'guardian', 'Ben Mitchell', 'Guardianship order'); fails := fails || coalesce('[LN1 care-only marked] ', '[participant_docs_agreement_regression.sql:269 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'contact_not_full_access' then fails := fails || coalesce('[LN1c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:270 failure (message had a NULL part)]'); end if; end;
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', '  '); fails := fails || coalesce('[LN1 no evidence] ', '[participant_docs_agreement_regression.sql:271 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'evidence_required' then fails := fails || coalesce('[LN1e ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:272 failure (message had a NULL part)]'); end if; end;
  begin perform public.staff_set_legal_nominee(f_full, 'best_friend', 'Karen Anne Mitchell', 'x'); fails := fails || coalesce('[LN1 bad type] ', '[participant_docs_agreement_regression.sql:273 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_nominee_type' then fails := fails || coalesce('[LN1t ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:274 failure (message had a NULL part)]'); end if; end;
  v_j := public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', '  Karen   Anne Mitchell ', 'NDIA plan nominee letter dated 1 Sep 2026, on file');
  ln1 := (v_j->>'id')::uuid;
  if not exists (select 1 from public.participant_legal_nominees where id = ln1 and family_id = f_full and client_id = v_c
                   and legal_name = 'Karen Anne Mitchell' and nominee_type = 'ndis_plan_nominee' and marked_by = v_mgr and ended_at is null) then
    fails := fails || coalesce('[LN1 row ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:279 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs where entity_id = f_full and action = 'legal_nominee_marked' and user_id = v_mgr;
  if v_n <> 1 then fails := fails || coalesce('[LN1 audit ' || v_n || '] ', '[participant_docs_agreement_regression.sql:282 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title like 'Karen Mitchell is recorded as your NDIS plan nominee%';
  if v_n <> 1 then fails := fails || coalesce('[LN1 participant not told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:284 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  begin update public.participant_legal_nominees set legal_name = 'Someone Else' where id = ln1; fails := fails || coalesce('[LN1 record edited] ', '[participant_docs_agreement_regression.sql:286 failure (message had a NULL part)]');
  exception when others then null; end;

  -- LN2: the nominee signs on /m/f/agreement with their OWN legal name; non-nominee family stay read-only.
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if not coalesce((v_j->>'can_sign')::boolean, false) or v_j->'signer'->>'role' is distinct from 'nominee' or v_j->'signer'->>'legal_name' is distinct from 'Karen Anne Mitchell'
     or v_j->'signer'->>'on_behalf_of' is distinct from 'Sarah Mitchell' or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric is distinct from 70.23 then
    fails := fails || coalesce('[LN2 nominee view ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:294 failure (message had a NULL part)]');
  end if;
  begin perform public.mportal_accept_agreement(a3, 'Karen Mitchell', true); fails := fails || coalesce('[LN2 display name accepted] ', '[participant_docs_agreement_regression.sql:296 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || coalesce('[LN2d ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:297 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_accept_agreement(a3, 'Sarah Mitchell', true); fails := fails || coalesce('[LN2 participant name accepted from nominee] ', '[participant_docs_agreement_regression.sql:298 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || coalesce('[LN2p ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:299 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_accept_agreement(a3, 'Ben Mitchell', true); fails := fails || coalesce('[LN2 care-only signed] ', '[participant_docs_agreement_regression.sql:301 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || coalesce('[LN2c ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:302 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_accept_agreement(a3, 'karen anne  MITCHELL', true);
  if v_j->>'signed_by_role' is distinct from 'nominee' then fails := fails || coalesce('[LN2 result ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:305 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.service_agreement_acceptances
   where agreement_id = a3 and accepted_by = v_full and accepted_role = 'nominee' and signed_by_contact_id = f_full and nominee_id = ln1
     and nominee_type = 'ndis_plan_nominee' and signer_legal_name = 'Karen Anne Mitchell' and on_behalf_of_client_id = v_c
     and on_behalf_of_name = 'Sarah Mitchell' and typed_name = 'karen anne MITCHELL'
     and (snapshot->'lines'->0->>'unit_price')::numeric = 70.23 and (snapshot->>'value')::numeric = 14000
     and snapshot_sha256 = encode(pg_catalog.sha256(convert_to(snapshot::text, 'UTF8')), 'hex');
  if v_n <> 1 then fails := fails || coalesce('[LN2 acceptance record] ', '[participant_docs_agreement_regression.sql:312 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.service_agreements where id = a3 and status = 'signed') then fails := fails || coalesce('[LN2 not signed] ', '[participant_docs_agreement_regression.sql:313 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your service agreement was signed';
  if v_n <> 1 then fails := fails || coalesce('[LN2 participant not told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:315 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = a3 and action = 'service_agreement_accepted_in_app'
     and new_data->>'signed_by_role' = 'nominee' and new_data->>'signed_by_contact_id' = f_full::text;
  if v_n <> 1 then fails := fails || coalesce('[LN2 audit ' || v_n || '] ', '[participant_docs_agreement_regression.sql:318 failure (message had a NULL part)]'); end if;
  v_j := public.mportal_agreement();
  if v_j->'acceptance'->>'role' is distinct from 'nominee' or v_j->'acceptance'->>'on_behalf_of' is distinct from 'Sarah Mitchell' then fails := fails || coalesce('[LN2 acceptance view ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:320 failure (message had a NULL part)]'); end if;

  -- LN3: ending the record (managers/admins, reason required, audited) takes the signing right away.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_end_legal_nominee(f_full, ' '); fails := fails || coalesce('[LN3 no reason] ', '[participant_docs_agreement_regression.sql:324 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'note_required' then fails := fails || coalesce('[LN3n ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:325 failure (message had a NULL part)]'); end if; end;
  perform public.staff_end_legal_nominee(f_full, 'Plan nominee arrangement ended');
  if not exists (select 1 from public.participant_legal_nominees where id = ln1 and ended_at is not null and ended_by = v_mgr) then fails := fails || coalesce('[LN3 not ended] ', '[participant_docs_agreement_regression.sql:327 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = f_full and action = 'legal_nominee_ended';
  if v_n <> 1 then fails := fails || coalesce('[LN3 audit ' || v_n || '] ', '[participant_docs_agreement_regression.sql:329 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if coalesce((v_j->>'can_sign')::boolean, true) or v_j ? 'signer' and jsonb_typeof(v_j->'signer') <> 'null' then fails := fails || coalesce('[LN3 still signs ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:332 failure (message had a NULL part)]'); end if;

  -- NM1: the participant nominates a contact; it is pending, inactive and opens nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_nominate_family('Wendy  Cooper', 'Wendy@Example.test', 'Aunt', 'Takes me to appointments');
  n1 := (v_j->>'id')::uuid;
  if not exists (select 1 from public.family_portal_users where id = n1 and approval_status = 'pending' and not is_active
                   and email = 'wendy@example.test' and name = 'Wendy Cooper' and nominated_by = v_part and access_scope = 'care' and access_scope_set_at is null) then
    fails := fails || coalesce('[NM1 row] ', '[participant_docs_agreement_regression.sql:340 failure (message had a NULL part)]');
  end if;
  begin perform public.mportal_nominate_family('Wendy Cooper', 'wendy@example.test'); fails := fails || coalesce('[NM1 duplicate] ', '[participant_docs_agreement_regression.sql:342 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'contact_exists' then fails := fails || coalesce('[NM1d ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:343 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_nominate_family('Karen', 'FULL@x.test'); fails := fails || coalesce('[NM1 existing contact] ', '[participant_docs_agreement_regression.sql:344 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'contact_exists' then fails := fails || coalesce('[NM1e ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:345 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_nominate_family('Bad Email', 'not-an-email'); fails := fails || coalesce('[NM1 email] ', '[participant_docs_agreement_regression.sql:346 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_email' then fails := fails || coalesce('[NM1i ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:347 failure (message had a NULL part)]'); end if; end;
  v_j := public.mportal_nominate_family('Tom Cooper', 'tom@example.test', 'Uncle');
  n2 := (v_j->>'id')::uuid;
  v_j := public.mportal_family_nominations();
  if jsonb_array_length(v_j) is distinct from 2 then fails := fails || coalesce('[NM1 list ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:351 failure (message had a NULL part)]'); end if;
  v_j := public.mportal_context();
  if exists (select 1 from jsonb_array_elements(v_j->'family') x where x->>'id' = n1::text) then fails := fails || coalesce('[NM1 pending in family list] ', '[participant_docs_agreement_regression.sql:353 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  begin perform public.mportal_nominate_family('Someone', 's@example.test'); fails := fails || coalesce('[NM1 family nominated] ', '[participant_docs_agreement_regression.sql:355 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || coalesce('[NM1f ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:356 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.notifications where user_id = v_coord and title = 'Family contact nominated — Sarah Mitchell';
  if v_n <> 2 then fails := fails || coalesce('[NM1 team told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:358 failure (message had a NULL part)]'); end if;

  -- NM2: staff decide. Approval → the participant is asked to choose what to share (consent screen).
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin perform public.staff_decide_family_nomination(n1, true, null); fails := fails || coalesce('[NM2 non-manager approved] ', '[participant_docs_agreement_regression.sql:362 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[NM2a ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:363 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.staff_decide_family_nomination(n1, true, null);
  if not coalesce((v_j->>'invite_ready')::boolean, false) then fails := fails || coalesce('[NM2 ' || v_j::text || '] ', '[participant_docs_agreement_regression.sql:366 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.family_portal_users where id = n1 and approval_status = 'approved' and is_active and access_scope_set_at is null) then
    fails := fails || coalesce('[NM2 not approved] ', '[participant_docs_agreement_regression.sql:368 failure (message had a NULL part)]');
  end if;
  begin perform public.staff_decide_family_nomination(n2, false, null); fails := fails || coalesce('[NM2 decline w/o reason] ', '[participant_docs_agreement_regression.sql:370 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'note_required' then fails := fails || coalesce('[NM2n ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:371 failure (message had a NULL part)]'); end if; end;
  perform public.staff_decide_family_nomination(n2, false, 'We could not verify this person');
  if not exists (select 1 from public.family_portal_users where id = n2 and approval_status = 'denied' and revoked_at is not null) then fails := fails || coalesce('[NM2 not denied] ', '[participant_docs_agreement_regression.sql:373 failure (message had a NULL part)]'); end if;
  begin perform public.staff_decide_family_nomination(f_full, true, null); fails := fails || coalesce('[NM2 non-nomination] ', '[participant_docs_agreement_regression.sql:374 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_nomination' then fails := fails || coalesce('[NM2x ' || sqlerrm || '] ', '[participant_docs_agreement_regression.sql:375 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.notifications where user_id = v_part and title in ('Wendy Cooper was approved as your family contact', 'Tom Cooper was not added as a family contact');
  if v_n <> 2 then fails := fails || coalesce('[NM2 participant told ' || v_n || '] ', '[participant_docs_agreement_regression.sql:377 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if not exists (select 1 from jsonb_array_elements(v_j->'consent_pending') x where x->>'id' = n1::text) then fails := fails || coalesce('[NM2 no consent step] ', '[participant_docs_agreement_regression.sql:380 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  if fails is distinct from '' then raise exception 'PARTICIPANT DOCS/AGREEMENT/NOMINATION REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'participant docs / agreement / nomination regression: all checks passed';
end $$;

rollback;
