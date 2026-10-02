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
  if (select shared_with_client from public.client_documents where id = d3) then fails := fails || '[DS1 insert arrived shared] '; end if;
  begin update public.client_documents set shared_with_client = true where id = d1; fails := fails || '[DS1 direct share] ';
  exception when others then if sqlerrm <> 'use_staff_set_document_shared' then fails := fails || '[DS1 ' || sqlerrm || '] '; end if; end;

  -- DS2: the participant, a family contact and staff of another tenant cannot share.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_document_shared(d1, true); fails := fails || '[DS2 participant shared] '; exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_document_shared(d1, true); fails := fails || '[DS2 other tenant shared] '; exception when others then null; end;

  -- DS3: the assigned coordinator shares; participant + full-access contact are told, care-only isn't.
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  v_j := public.staff_set_document_shared(d1, true);
  if not (v_j->>'shared')::boolean then fails := fails || '[DS3 ' || v_j::text || '] '; end if;
  select count(*) into v_n from public.notifications where title = 'New document in your app' and user_id = any(array[v_part, v_full]);
  if v_n <> 2 then fails := fails || '[DS3 told ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where title = 'New document in your app' and user_id = v_care;
  if v_n <> 0 then fails := fails || '[DS3 care-only told] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = d1 and action = 'client_document_shared';
  if v_n <> 1 then fails := fails || '[DS3 audit ' || v_n || '] '; end if;
  -- DS4: placeholders and files outside the participant's folder are never shareable.
  begin perform public.staff_set_document_shared(d2, true); fails := fails || '[DS4 placeholder] ';
  exception when others then if sqlerrm <> 'document_not_shareable' then fails := fails || '[DS4 ' || sqlerrm || '] '; end if; end;
  begin perform public.staff_set_document_shared(d5, true); fails := fails || '[DS4 wrong folder] ';
  exception when others then if sqlerrm <> 'document_not_shareable' then fails := fails || '[DS4b ' || sqlerrm || '] '; end if; end;

  -- DOC1: what each viewer sees.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if jsonb_array_length(v_j->'documents') <> 1 or v_j->'documents'->0->>'id' <> d1::text then fails := fails || '[DOC1 participant ' || v_j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if jsonb_array_length(v_j->'documents') <> 1 then fails := fails || '[DOC1 full family] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  v_j := public.mportal_documents();
  if (v_j->>'allowed')::boolean or v_j ? 'documents' then fails := fails || '[DOC1 care-only sees documents] '; end if;

  -- DOC2: the signed-link gate.
  begin perform public.mportal_document_access(d1); fails := fails || '[DOC2 care-only opened] ';
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || '[DOC2c ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_document_access(d1);
  if v_j->>'path' <> 'client-docs/' || v_t || '/' || v_c || '/1-plan.pdf' then fails := fails || '[DOC2 path ' || v_j::text || '] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = d1 and action = 'client_document_opened_in_app' and user_id = v_part;
  if v_n <> 1 then fails := fails || '[DOC2 audit ' || v_n || '] '; end if;
  begin perform public.mportal_document_access(d4); fails := fails || '[DOC2 unshared opened] ';
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || '[DOC2u ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_document_access(d3); fails := fails || '[DOC2 other participant opened] ';
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || '[DOC2o ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.mportal_document_access(d1); fails := fails || '[DOC2 staff via portal gate] '; exception when others then null; end;

  -- RQ1: request a copy (participant / full-access family; one open request per kind).
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_document('ndis_plan', null);
  r1 := (v_j->>'id')::uuid;
  select count(*) into v_n from public.portal_requests where id = r1 and request_type = 'document_copy' and status = 'pending'
     and requester_role = 'client' and message = 'Document access — NDIS plan copy';
  if v_n <> 1 then fails := fails || '[RQ1 ' || v_j::text || '] '; end if;
  begin perform public.mportal_request_document('ndis_plan', null); fails := fails || '[RQ1 duplicate] ';
  exception when others then if sqlerrm <> 'request_already_open' then fails := fails || '[RQ1d ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_request_document('other', '  '); fails := fails || '[RQ1 other w/o detail] ';
  exception when others then if sqlerrm <> 'details_required' then fails := fails || '[RQ1o ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_request_document('care_plan', null); fails := fails || '[RQ1 care-only requested] ';
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || '[RQ1c ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.notifications where user_id = v_coord and title like 'Document access — NDIS plan copy%';
  if v_n <> 1 then fails := fails || '[RQ1 team not told ' || v_n || '] '; end if;

  -- RQ2: staff fulfil it by sharing a filed document; the requester hears.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_fulfil_document_request(r1, d4, null); fails := fails || '[RQ2 participant fulfilled] '; exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_fulfil_document_request(r1, d3, null); fails := fails || '[RQ2 other client doc] ';
  exception when others then if sqlerrm <> 'document_not_found' then fails := fails || '[RQ2x ' || sqlerrm || '] '; end if; end;
  v_j := public.staff_fulfil_document_request(r1, d4, null);
  if not exists (select 1 from public.client_documents where id = d4 and shared_with_client and shared_by = v_mgr) then fails := fails || '[RQ2 not shared] '; end if;
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes = 'Shared: Care plan.pdf' and reviewed_by = v_mgr) then
    fails := fails || '[RQ2 request ' || v_j::text || '] ';
  end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your document is ready';
  if v_n <> 1 then fails := fails || '[RQ2 requester not told] '; end if;
  begin perform public.staff_fulfil_document_request(r1, d4, null); fails := fails || '[RQ2 twice] ';
  exception when others then if sqlerrm <> 'request_closed' then fails := fails || '[RQ2t ' || sqlerrm || '] '; end if; end;

  -- ST1: statement re-send (needs a statement for the month; one every 10 minutes per month).
  perform set_config('request.jwt.claims', '', true);
  v_month := date_trunc('month', (now() at time zone public.tenant_tz(v_t))::date)::date;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_month, '09:00', '12:00', 'completed', 'Community access'),
         (v_t, v_c, (v_month - interval '1 month')::date, '09:00', '11:00', 'completed', 'Community access');
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_statement_resend(v_month);
  r1 := (v_j->>'id')::uuid;
  if jsonb_array_length(v_j->'rows') <> 1 or v_j->>'email' is null or v_j->>'label' not like 'Statement re-send — %' then fails := fails || '[ST1 ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.portal_requests where id = r1 and request_type = 'statement_resend' and status = 'pending' and requester_role = 'family') then
    fails := fails || '[ST1 row] ';
  end if;
  begin perform public.mportal_request_statement_resend(v_month); fails := fails || '[ST1 flood] ';
  exception when others then if sqlerrm <> 'request_already_open' then fails := fails || '[ST1f ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_request_statement_resend((v_month - interval '5 months')::date); fails := fails || '[ST1 empty month] ';
  exception when others then if sqlerrm <> 'no_statement_for_month' then fails := fails || '[ST1e ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_request_statement_resend((v_month + interval '1 month')::date); fails := fails || '[ST1 future] ';
  exception when others then if sqlerrm <> 'invalid_month' then fails := fails || '[ST1m ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_request_statement_resend(v_month); fails := fails || '[ST1 care-only] ';
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || '[ST1c ' || sqlerrm || '] '; end if; end;

  -- ST2: the outcome — queued with delivery set up auto-completes; otherwise it stays with staff.
  perform set_config('request.jwt.claims', '', true);
  perform public.statement_resend_outcome(r1, true, true, 'msg-1', null);
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes like 'Emailed to %') then fails := fails || '[ST2 auto-complete] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_request_statement_resend((v_month - interval '1 month')::date);
  r1 := (v_j->>'id')::uuid;
  perform set_config('request.jwt.claims', '', true);
  perform public.statement_resend_outcome(r1, true, false, 'msg-2', null);
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'pending' and payload->>'email_problem' = 'email_delivery_not_configured') then
    fails := fails || '[ST2 not configured closed it] ';
  end if;
  select count(*) into v_n from public.notifications where user_id = v_coord and title like 'Statement re-send needs you%';
  if v_n <> 1 then fails := fails || '[ST2 team not told ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_close_portal_request(r1, 'actioned', ' '); fails := fails || '[ST2 close w/o note] ';
  exception when others then if sqlerrm <> 'note_required' then fails := fails || '[ST2n ' || sqlerrm || '] '; end if; end;
  perform public.staff_close_portal_request(r1, 'actioned', 'Posted a printed copy');
  if not exists (select 1 from public.portal_requests where id = r1 and status = 'actioned' and review_notes = 'Posted a printed copy') then fails := fails || '[ST2 close] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your request is done';
  if v_n <> 1 then fails := fails || '[ST2 requester not told] '; end if;
  begin perform public.staff_close_portal_request(r1, 'rejected', 'x'); fails := fails || '[ST2 closed twice] ';
  exception when others then if sqlerrm <> 'request_closed' then fails := fails || '[ST2t ' || sqlerrm || '] '; end if; end;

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
  if v_j->'agreement'->>'id' <> a2::text or not (v_j->>'can_sign')::boolean
     or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric <> 70.23 then fails := fails || '[AG1 view ' || v_j::text || '] '; end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', false); fails := fails || '[AG1 no confirm] ';
  exception when others then if sqlerrm <> 'confirm_required' then fails := fails || '[AG1c ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_accept_agreement(a2, 'Someone Else', true); fails := fails || '[AG1 wrong name] ';
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || '[AG1n ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if (v_j->>'can_sign')::boolean then fails := fails || '[AG1 family can sign] '; end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', true); fails := fails || '[AG1 family signed] ';
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || '[AG1f ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if (v_j->>'allowed')::boolean then fails := fails || '[AG1 care-only sees agreement] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1","user-agent":"Phone/1.0"}', true);
  v_j := public.mportal_accept_agreement(a2, '  sarah   MITCHELL ', true);
  perform set_config('request.headers', '', true);
  if not exists (select 1 from public.service_agreements where id = a2 and status = 'signed' and signed_at is not null) then fails := fails || '[AG1 not signed] '; end if;
  if not exists (select 1 from public.service_agreements where id = a1 and status = 'superseded') then fails := fails || '[AG1 parent not superseded] '; end if;
  select count(*) into v_n from public.service_agreement_acceptances
   where agreement_id = a2 and accepted_by = v_part and typed_name = 'sarah MITCHELL' and ip = '203.0.113.7'
     and user_agent = 'Phone/1.0' and length(snapshot_sha256) = 64 and agreement_version = 2
     and (snapshot->'lines'->0->>'hours')::numeric = 100;
  if v_n <> 1 then fails := fails || '[AG1 acceptance record] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_coord and title = 'Service agreement signed — Sarah Mitchell';
  if v_n <> 1 then fails := fails || '[AG1 coordinator not told] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Service agreement signed — Sarah Mitchell';
  if v_n <> 1 then fails := fails || '[AG1 manager not told ' || v_n || '] '; end if;
  begin perform public.mportal_accept_agreement(a2, 'Sarah Mitchell', true); fails := fails || '[AG1 twice] ';
  exception when others then if sqlerrm <> 'not_signable' then fails := fails || '[AG1t ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', '', true);
  begin update public.service_agreement_acceptances set typed_name = 'x' where agreement_id = a2; fails := fails || '[AG1 acceptance edited] ';
  exception when others then null; end;
  -- AG2: plan-managed participants see no dollar figures on the agreement.
  v_j := public._mportal_agreement_view(a2, false);
  if v_j->'lines'->0 ? 'unit_price' and v_j->'lines'->0->>'unit_price' is not null or v_j->>'value' is not null then fails := fails || '[AG2 money shown] '; end if;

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
  if v_j->'agreement'->>'id' <> a3::text or not (v_j->>'money_shown')::boolean
     or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric <> 70.23
     or (v_j->'agreement'->'lines'->0->>'amount')::numeric <> 8427.6 or (v_j->'agreement'->>'value')::numeric <> 14000 then
    fails := fails || '[AG3 plan-managed prices hidden ' || v_j::text || '] ';
  end if;
  if v_j->'signer'->>'role' <> 'participant' or v_j->'signer'->>'legal_name' <> 'Sarah Mitchell' then fails := fails || '[AG3 signer ' || coalesce(v_j->>'signer', 'null') || '] '; end if;
  -- AG4: legal name only — the participant's preferred name is refused, alone or with the surname.
  begin perform public.mportal_accept_agreement(a3, 'Sally Mitchell', true); fails := fails || '[AG4 preferred name accepted] ';
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || '[AG4 ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_accept_agreement(a3, 'Sally', true); fails := fails || '[AG4 preferred name alone accepted] ';
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || '[AG4b ' || sqlerrm || '] '; end if; end;

  -- LN1: only managers/admins record a legal nominee; it needs a full-access contact, a type, the
  -- nominee's legal name and an evidence note.
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'NDIA nominee letter'); fails := fails || '[LN1 coordinator marked] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[LN1a ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'x'); fails := fails || '[LN1 participant marked] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', 'x'); fails := fails || '[LN1 other tenant marked] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_set_legal_nominee(f_care, 'guardian', 'Ben Mitchell', 'Guardianship order'); fails := fails || '[LN1 care-only marked] ';
  exception when others then if sqlerrm <> 'contact_not_full_access' then fails := fails || '[LN1c ' || sqlerrm || '] '; end if; end;
  begin perform public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', 'Karen Anne Mitchell', '  '); fails := fails || '[LN1 no evidence] ';
  exception when others then if sqlerrm <> 'evidence_required' then fails := fails || '[LN1e ' || sqlerrm || '] '; end if; end;
  begin perform public.staff_set_legal_nominee(f_full, 'best_friend', 'Karen Anne Mitchell', 'x'); fails := fails || '[LN1 bad type] ';
  exception when others then if sqlerrm <> 'invalid_nominee_type' then fails := fails || '[LN1t ' || sqlerrm || '] '; end if; end;
  v_j := public.staff_set_legal_nominee(f_full, 'ndis_plan_nominee', '  Karen   Anne Mitchell ', 'NDIA plan nominee letter dated 1 Sep 2026, on file');
  ln1 := (v_j->>'id')::uuid;
  if not exists (select 1 from public.participant_legal_nominees where id = ln1 and family_id = f_full and client_id = v_c
                   and legal_name = 'Karen Anne Mitchell' and nominee_type = 'ndis_plan_nominee' and marked_by = v_mgr and ended_at is null) then
    fails := fails || '[LN1 row ' || v_j::text || '] ';
  end if;
  select count(*) into v_n from public.audit_logs where entity_id = f_full and action = 'legal_nominee_marked' and user_id = v_mgr;
  if v_n <> 1 then fails := fails || '[LN1 audit ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title like 'Karen Mitchell is recorded as your NDIS plan nominee%';
  if v_n <> 1 then fails := fails || '[LN1 participant not told ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', '', true);
  begin update public.participant_legal_nominees set legal_name = 'Someone Else' where id = ln1; fails := fails || '[LN1 record edited] ';
  exception when others then null; end;

  -- LN2: the nominee signs on /m/f/agreement with their OWN legal name; non-nominee family stay read-only.
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if not (v_j->>'can_sign')::boolean or v_j->'signer'->>'role' <> 'nominee' or v_j->'signer'->>'legal_name' <> 'Karen Anne Mitchell'
     or v_j->'signer'->>'on_behalf_of' <> 'Sarah Mitchell' or (v_j->'agreement'->'lines'->0->>'unit_price')::numeric <> 70.23 then
    fails := fails || '[LN2 nominee view ' || v_j::text || '] ';
  end if;
  begin perform public.mportal_accept_agreement(a3, 'Karen Mitchell', true); fails := fails || '[LN2 display name accepted] ';
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || '[LN2d ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_accept_agreement(a3, 'Sarah Mitchell', true); fails := fails || '[LN2 participant name accepted from nominee] ';
  exception when others then if sqlerrm <> 'name_mismatch' then fails := fails || '[LN2p ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  begin perform public.mportal_accept_agreement(a3, 'Ben Mitchell', true); fails := fails || '[LN2 care-only signed] ';
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || '[LN2c ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_accept_agreement(a3, 'karen anne  MITCHELL', true);
  if v_j->>'signed_by_role' <> 'nominee' then fails := fails || '[LN2 result ' || v_j::text || '] '; end if;
  select count(*) into v_n from public.service_agreement_acceptances
   where agreement_id = a3 and accepted_by = v_full and accepted_role = 'nominee' and signed_by_contact_id = f_full and nominee_id = ln1
     and nominee_type = 'ndis_plan_nominee' and signer_legal_name = 'Karen Anne Mitchell' and on_behalf_of_client_id = v_c
     and on_behalf_of_name = 'Sarah Mitchell' and typed_name = 'karen anne MITCHELL'
     and (snapshot->'lines'->0->>'unit_price')::numeric = 70.23 and (snapshot->>'value')::numeric = 14000
     and snapshot_sha256 = encode(pg_catalog.sha256(convert_to(snapshot::text, 'UTF8')), 'hex');
  if v_n <> 1 then fails := fails || '[LN2 acceptance record] '; end if;
  if not exists (select 1 from public.service_agreements where id = a3 and status = 'signed') then fails := fails || '[LN2 not signed] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_part and title = 'Your service agreement was signed';
  if v_n <> 1 then fails := fails || '[LN2 participant not told ' || v_n || '] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = a3 and action = 'service_agreement_accepted_in_app'
     and new_data->>'signed_by_role' = 'nominee' and new_data->>'signed_by_contact_id' = f_full::text;
  if v_n <> 1 then fails := fails || '[LN2 audit ' || v_n || '] '; end if;
  v_j := public.mportal_agreement();
  if v_j->'acceptance'->>'role' <> 'nominee' or v_j->'acceptance'->>'on_behalf_of' <> 'Sarah Mitchell' then fails := fails || '[LN2 acceptance view ' || v_j::text || '] '; end if;

  -- LN3: ending the record (managers/admins, reason required, audited) takes the signing right away.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.staff_end_legal_nominee(f_full, ' '); fails := fails || '[LN3 no reason] ';
  exception when others then if sqlerrm <> 'note_required' then fails := fails || '[LN3n ' || sqlerrm || '] '; end if; end;
  perform public.staff_end_legal_nominee(f_full, 'Plan nominee arrangement ended');
  if not exists (select 1 from public.participant_legal_nominees where id = ln1 and ended_at is not null and ended_by = v_mgr) then fails := fails || '[LN3 not ended] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = f_full and action = 'legal_nominee_ended';
  if v_n <> 1 then fails := fails || '[LN3 audit ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  v_j := public.mportal_agreement();
  if (v_j->>'can_sign')::boolean or v_j ? 'signer' and jsonb_typeof(v_j->'signer') <> 'null' then fails := fails || '[LN3 still signs ' || v_j::text || '] '; end if;

  -- NM1: the participant nominates a contact; it is pending, inactive and opens nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_nominate_family('Wendy  Cooper', 'Wendy@Example.test', 'Aunt', 'Takes me to appointments');
  n1 := (v_j->>'id')::uuid;
  if not exists (select 1 from public.family_portal_users where id = n1 and approval_status = 'pending' and not is_active
                   and email = 'wendy@example.test' and name = 'Wendy Cooper' and nominated_by = v_part and access_scope = 'care' and access_scope_set_at is null) then
    fails := fails || '[NM1 row] ';
  end if;
  begin perform public.mportal_nominate_family('Wendy Cooper', 'wendy@example.test'); fails := fails || '[NM1 duplicate] ';
  exception when others then if sqlerrm <> 'contact_exists' then fails := fails || '[NM1d ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_nominate_family('Karen', 'FULL@x.test'); fails := fails || '[NM1 existing contact] ';
  exception when others then if sqlerrm <> 'contact_exists' then fails := fails || '[NM1e ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_nominate_family('Bad Email', 'not-an-email'); fails := fails || '[NM1 email] ';
  exception when others then if sqlerrm <> 'invalid_email' then fails := fails || '[NM1i ' || sqlerrm || '] '; end if; end;
  v_j := public.mportal_nominate_family('Tom Cooper', 'tom@example.test', 'Uncle');
  n2 := (v_j->>'id')::uuid;
  v_j := public.mportal_family_nominations();
  if jsonb_array_length(v_j) <> 2 then fails := fails || '[NM1 list ' || v_j::text || '] '; end if;
  v_j := public.mportal_context();
  if exists (select 1 from jsonb_array_elements(v_j->'family') x where x->>'id' = n1::text) then fails := fails || '[NM1 pending in family list] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_full, 'role', 'authenticated')::text, true);
  begin perform public.mportal_nominate_family('Someone', 's@example.test'); fails := fails || '[NM1 family nominated] ';
  exception when others then if sqlerrm <> 'participant_only' then fails := fails || '[NM1f ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.notifications where user_id = v_coord and title = 'Family contact nominated — Sarah Mitchell';
  if v_n <> 2 then fails := fails || '[NM1 team told ' || v_n || '] '; end if;

  -- NM2: staff decide. Approval → the participant is asked to choose what to share (consent screen).
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin perform public.staff_decide_family_nomination(n1, true, null); fails := fails || '[NM2 non-manager approved] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[NM2a ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.staff_decide_family_nomination(n1, true, null);
  if not (v_j->>'invite_ready')::boolean then fails := fails || '[NM2 ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.family_portal_users where id = n1 and approval_status = 'approved' and is_active and access_scope_set_at is null) then
    fails := fails || '[NM2 not approved] ';
  end if;
  begin perform public.staff_decide_family_nomination(n2, false, null); fails := fails || '[NM2 decline w/o reason] ';
  exception when others then if sqlerrm <> 'note_required' then fails := fails || '[NM2n ' || sqlerrm || '] '; end if; end;
  perform public.staff_decide_family_nomination(n2, false, 'We could not verify this person');
  if not exists (select 1 from public.family_portal_users where id = n2 and approval_status = 'denied' and revoked_at is not null) then fails := fails || '[NM2 not denied] '; end if;
  begin perform public.staff_decide_family_nomination(f_full, true, null); fails := fails || '[NM2 non-nomination] ';
  exception when others then if sqlerrm <> 'not_a_nomination' then fails := fails || '[NM2x ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.notifications where user_id = v_part and title in ('Wendy Cooper was approved as your family contact', 'Tom Cooper was not added as a family contact');
  if v_n <> 2 then fails := fails || '[NM2 participant told ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if not exists (select 1 from jsonb_array_elements(v_j->'consent_pending') x where x->>'id' = n1::text) then fails := fails || '[NM2 no consent step] '; end if;
  perform set_config('request.jwt.claims', '', true);

  if fails <> '' then raise exception 'PARTICIPANT DOCS/AGREEMENT/NOMINATION REGRESSION FAILED: %', fails; end if;
  raise notice 'participant docs / agreement / nomination regression: all checks passed';
end $$;

rollback;
