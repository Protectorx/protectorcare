-- Subcontractor workspace to the Desktop design (20260928140000): invoices to PRTCAS built from
-- geofence-verified visits, submitted by the subcontractor; client onboarding activated by PRTCAS;
-- one message list with PRTCAS operations. Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t1 uuid; v_t2 uuid; v_p uuid; v_pr uuid; v_pr2 uuid; v_e uuid; v_e2 uuid;
  v_own uuid; v_mgr uuid; v_x uuid; v_emp uuid; v_mirror uuid; v_sa uuid; v_sb uuid;
  v_d date := current_date - 1; v_inv uuid; v_inv2 uuid; v_req uuid; v_client uuid; v_thread uuid;
  v_n int; v_s text; v_num numeric; v_j jsonb; v_b boolean;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SD PRTCAS', 'sd-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('SD GreenLeaf', 'sdg-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t1;
  insert into public.tenants (name, slug, plan) values ('SD Other Sub', 'sdo-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t2;
  v_own := gen_random_uuid(); v_mgr := gen_random_uuid(); v_x := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'sd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_own, v_mgr, v_x]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_own, v_t1, 'Priya Green'), (v_mgr, v_t, 'Sam Riley'), (v_x, v_t2, 'Other Owner')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_own, 'company_admin'), (v_mgr, 'manager'), (v_x, 'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, city, latitude, longitude, geofence_radius_meters)
  values (v_t, 'Margaret Hale', 'aged_care', 'active', 'Northmead', -33.790, 150.990, 150) returning id into v_p;
  insert into ndis.providers (entity_name) values ('GreenLeaf Gardens') returning id into v_pr;
  insert into ndis.providers (entity_name) values ('Other Sub') returning id into v_pr2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'GreenLeaf Gardens Pty Ltd', 'GreenLeaf Gardens', 'active', v_pr, v_t1) returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'Other Sub Pty Ltd', 'active', v_pr2, v_t2) returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_own, 'owner', true), (v_e2, v_x, 'owner', true);

  -- M1: allocating the participant creates the mirror WITH the participant's location
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_pr, v_p, 'active');
  select id, latitude::text || ',' || longitude::text || ',' || geofence_radius_meters::text into v_mirror, v_s
    from public.clients where tenant_id = v_t1 and source_participant_id = v_p;
  if v_s is distinct from '-33.79,150.99,150' then fails := fails || '[M1 mirror location ' || coalesce(v_s, 'missing') || '] '; end if;
  -- M2: a location change on the participant follows to the mirror
  update public.clients set geofence_radius_meters = 200 where id = v_p;
  select geofence_radius_meters into v_n from public.clients where id = v_mirror;
  if v_n is distinct from 200 then fails := fails || '[M2 mirror radius ' || coalesce(v_n::text, 'null') || '] '; end if;

  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t1, 'Sam Whitaker', true, current_date - 200) returning id into v_emp;

  -- Visit A: checked in at the address; visit B: checked in 5 km away.
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t1, v_mirror, v_d, '09:00', '11:00', 'scheduled', 'Garden maintenance', 81) returning id into v_sa;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t1, v_mirror, v_d, '13:00', '15:00', 'scheduled', 'Garden maintenance', 81) returning id into v_sb;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, check_in_lat, check_in_lng)
  values (v_t1, v_mirror, v_emp, v_sa, (v_d + time '09:04') at time zone public.tenant_tz(v_t1), (v_d + time '11:02') at time zone public.tenant_tz(v_t1), -33.7901, 150.9901),
         (v_t1, v_mirror, v_emp, v_sb, (v_d + time '13:01') at time zone public.tenant_tz(v_t1), (v_d + time '15:00') at time zone public.tenant_tz(v_t1), -33.835, 150.990);
  update public.client_shifts set status = 'completed' where id in (v_sa, v_sb);

  -- C1: both visits are staged as DRAFT lines on one auto-built invoice; PRTCAS's queue is empty
  select count(*), min(c.status) || '/' || max(c.status), count(distinct c.sub_invoice_id) into v_n, v_s, v_num
    from public.subcontractor_shift_claims c where c.shift_id in (v_sa, v_sb);
  if v_n <> 2 or v_s is distinct from 'draft/draft' or v_num <> 1 then fails := fails || '[C1 staged ' || v_n || '/' || coalesce(v_s, 'null') || '/' || v_num || '] '; end if;
  select sub_invoice_id into v_inv from public.subcontractor_shift_claims where shift_id = v_sa;
  select invoice_number || '|' || status into v_s from public.subcontractor_invoices where id = v_inv;
  if v_s is distinct from 'INV-SC-001|draft' then fails := fails || '[C1b invoice ' || coalesce(v_s, 'null') || '] '; end if;
  if public._sub_visit_geofence(v_sa) is distinct from 'verified' or public._sub_visit_geofence(v_sb) is distinct from 'outside' then
    fails := fails || '[C1c geofence ' || coalesce(public._sub_visit_geofence(v_sa), 'null') || '/' || coalesce(public._sub_visit_geofence(v_sb), 'null') || '] ';
  end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_subcontractor_review_claims();
  if v_n <> 0 then fails := fails || '[C2 PRTCAS saw draft lines ' || v_n || '] '; end if;

  -- I1: the subcontractor sees the invoice: 1 billable line (verified), 1 held, 18% retained
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select i.lines || '|' || i.billable_lines || '|' || i.unverified_lines || '|' || i.value || '|' || i.retained || '|' || i.receive || '|' || i.value_is_estimate
    into v_s from public.get_my_subcontractor_invoices() i where i.id = v_inv;
  if v_s is distinct from '2|1|1|162.00|29.16|132.84|true' then fails := fails || '[I1 ' || coalesce(v_s, 'null') || '] '; end if;

  -- I2: another subcontractor sees nothing and cannot submit it
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_invoices();
  if v_n <> 0 then fails := fails || '[I2a other sub sees ' || v_n || '] '; end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv);
    fails := fails || '[I2b other sub submitted] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[I2b unexpected: ' || sqlerrm || '] '; end if; end;

  -- I3: submit — the verified line goes to PRTCAS, the unverified visit moves to a new draft
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_j := public.submit_subcontractor_invoice(v_inv);
  if (v_j->>'lines')::int <> 1 or (v_j->>'held')::int <> 1 or (v_j->>'receive')::numeric <> 132.84 then fails := fails || '[I3 ' || v_j::text || '] '; end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv);
    fails := fails || '[I3b submitted twice] ';
  exception when others then if sqlerrm <> 'already_submitted' then fails := fails || '[I3b unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;   -- claims are PRTCAS-side rows (RLS)
  select sub_invoice_id into v_inv2 from public.subcontractor_shift_claims where shift_id = v_sb;
  perform set_config('role', 'authenticated', true);
  select string_agg(invoice_number || ':' || status, ',' order by invoice_number) into v_s from public.subcontractor_invoices where entity_id = v_e;
  if v_s is distinct from 'INV-SC-001:submitted,INV-SC-002:draft' or v_inv2 = v_inv then fails := fails || '[I3c invoices ' || coalesce(v_s, 'null') || '] '; end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv2);
    fails := fails || '[I3d unverified invoice submitted] ';
  exception when others then if sqlerrm <> 'no_verified_visits' then fails := fails || '[I3d unexpected: ' || sqlerrm || '] '; end if; end;

  -- V1: Shifts & schedule shows the geofence result and the invoice line
  select string_agg(v.geofence || ':' || coalesce(v.invoice_number, '-') || ':' || coalesce(v.amount::text, '-'), ',' order by v.geofence desc)
    into v_s from public.get_my_subcontractor_visits() v where v.shift_id in (v_sa, v_sb);
  if v_s is distinct from 'verified:INV-SC-001:162.00,outside:INV-SC-002:162.00' then fails := fails || '[V1 ' || coalesce(v_s, 'null') || '] '; end if;

  -- I4: PRTCAS now has the line to review, and was notified
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_subcontractor_review_claims();
  if v_n <> 1 then fails := fails || '[I4a PRTCAS queue ' || v_n || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Subcontractor invoice submitted';
  if v_n <> 1 then fails := fails || '[I4b PRTCAS not notified] '; end if;

  -- O1: onboarding — the subcontractor sends a client; PRTCAS activates; the mirror appears
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_req := public.submit_sub_client_onboarding('Robert Ellis', 'ndis', 'Lawns & access paths', 'Monthly · 1st Thu', 'NDIS core');
  begin
    perform public.submit_sub_client_onboarding('June Okafor', 'chsp', 'Garden safety tidy', null, null, null, null, null, null, 'someone-else/x/file.pdf');
    fails := fails || '[O1a foreign file path accepted] ';
  exception when others then if sqlerrm <> 'invalid_file_path' then fails := fails || '[O1a unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.withdraw_sub_client_onboarding(v_req);
    fails := fails || '[O1b other sub withdrew] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[O1b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.decide_sub_client_onboarding(v_req, true);
    fails := fails || '[O1c subcontractor activated] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[O1c unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.decide_sub_client_onboarding(v_req, false, null, ' ');
    fails := fails || '[O1d decline without reason] ';
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || '[O1d unexpected: ' || sqlerrm || '] '; end if; end;
  v_client := public.decide_sub_client_onboarding(v_req, true);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.clients where tenant_id = v_t1 and source_participant_id = v_client and deleted_at is null;
  if v_n <> 1 then fails := fails || '[O2a mirror not created] '; end if;
  select count(*) into v_n from public.clients where tenant_id = v_t2 and source_participant_id = v_client;
  if v_n <> 0 then fails := fails || '[O2b other sub got the client] '; end if;
  select status into v_s from public.sub_client_onboarding_requests where id = v_req;
  if v_s is distinct from 'activated' then fails := fails || '[O2c request ' || coalesce(v_s, 'null') || '] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_own and title = 'Client activated';
  if v_n <> 1 then fails := fails || '[O2d subcontractor not told] '; end if;

  -- MS1: a message to PRTCAS operations lands in PRTCAS's tenant with its manager on the thread
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_thread := public.send_subcontractor_message(null, 'When is the next remittance run?');
  perform set_config('role', 'postgres', true); reset role;
  select tenant_id = v_t into v_b from public.message_threads where id = v_thread;
  if v_b is distinct from true then fails := fails || '[MS1a thread not in PRTCAS tenant] '; end if;
  select count(*) into v_n from public.thread_participants where thread_id = v_thread and user_id = v_mgr;
  if v_n <> 1 then fails := fails || '[MS1b PRTCAS manager not on thread] '; end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type, created_at)
  values (v_t, v_thread, v_mgr, public._msg_encode('Tonight — INV-SC-001 is approved.'), 'text', now() + interval '1 second');

  -- MS2: the reply shows as unread from "PRTCAS operations"; opening it marks it read
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select t.from_name || '|' || t.from_kind || '|' || t.last_message || '|' || t.unread || '|' || t.awaiting_reply into v_s
    from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from 'PRTCAS operations|prtcas|Tonight — INV-SC-001 is approved.|1|true' then fails := fails || '[MS2a ' || coalesce(v_s, 'null') || '] '; end if;
  select count(*) into v_n from public.get_my_subcontractor_thread_messages(v_thread);
  if v_n <> 2 then fails := fails || '[MS2b messages ' || v_n || '] '; end if;
  select t.unread into v_n from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_n is distinct from 0 then fails := fails || '[MS2c still unread ' || coalesce(v_n::text, 'null') || '] '; end if;

  -- MS3: another subcontractor cannot read or post to it
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.send_subcontractor_message(v_thread, 'hello');
    fails := fails || '[MS3a outsider posted] ';
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || '[MS3a unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.get_my_subcontractor_thread_messages(v_thread);
    fails := fails || '[MS3b outsider read] ';
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || '[MS3b unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails <> '' then
    raise exception 'SUBCONTRACTOR DESIGN REGRESSION FAILED: %', fails;
  end if;
  raise notice 'subcontractor design regression: all checks passed';
end $$;

rollback;
