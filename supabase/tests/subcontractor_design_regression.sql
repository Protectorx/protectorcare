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
  v_wk uuid; v_emp2 uuid; v_p2 uuid; v_fam uuid; v_thread2 uuid; v_claim uuid; v_op uuid; v_plan uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SD PRTCAS', 'sd-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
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
  if v_s is distinct from '-33.79,150.99,150' then fails := fails || coalesce('[M1 mirror location ' || coalesce(v_s, 'missing') || '] ', '[subcontractor_design_regression.sql:48 failure (message had a NULL part)]'); end if;
  -- M2: a location change on the participant follows to the mirror
  update public.clients set geofence_radius_meters = 200 where id = v_p;
  select geofence_radius_meters into v_n from public.clients where id = v_mirror;
  if v_n is distinct from 200 then fails := fails || coalesce('[M2 mirror radius ' || coalesce(v_n::text, 'null') || '] ', '[subcontractor_design_regression.sql:52 failure (message had a NULL part)]'); end if;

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
  if v_n <> 2 or v_s is distinct from 'draft/draft' or v_num <> 1 then fails := fails || coalesce('[C1 staged ' || v_n || '/' || coalesce(v_s, 'null') || '/' || v_num || '] ', '[subcontractor_design_regression.sql:69 failure (message had a NULL part)]'); end if;
  select sub_invoice_id into v_inv from public.subcontractor_shift_claims where shift_id = v_sa;
  select invoice_number || '|' || status into v_s from public.subcontractor_invoices where id = v_inv;
  if v_s is distinct from 'INV-SC-001|draft' then fails := fails || coalesce('[C1b invoice ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:72 failure (message had a NULL part)]'); end if;
  if public._sub_visit_geofence(v_sa) is distinct from 'verified' or public._sub_visit_geofence(v_sb) is distinct from 'outside' then
    fails := fails || coalesce('[C1c geofence ' || coalesce(public._sub_visit_geofence(v_sa), 'null') || '/' || coalesce(public._sub_visit_geofence(v_sb), 'null') || '] ', '[subcontractor_design_regression.sql:74 failure (message had a NULL part)]');
  end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_subcontractor_review_claims();
  if v_n <> 0 then fails := fails || coalesce('[C2 PRTCAS saw draft lines ' || v_n || '] ', '[subcontractor_design_regression.sql:80 failure (message had a NULL part)]'); end if;

  -- I1: the subcontractor sees the invoice: 1 billable line (verified), 1 held, 18% retained
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select i.lines || '|' || i.billable_lines || '|' || i.unverified_lines || '|' || i.value || '|' || i.retained || '|' || i.receive || '|' || i.value_is_estimate
    into v_s from public.get_my_subcontractor_invoices() i where i.id = v_inv;
  if v_s is distinct from '2|1|1|162.00|29.16|132.84|true' then fails := fails || coalesce('[I1 ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:86 failure (message had a NULL part)]'); end if;

  -- I2: another subcontractor sees nothing and cannot submit it
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_invoices();
  if v_n <> 0 then fails := fails || coalesce('[I2a other sub sees ' || v_n || '] ', '[subcontractor_design_regression.sql:91 failure (message had a NULL part)]'); end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv);
    fails := fails || coalesce('[I2b other sub submitted] ', '[subcontractor_design_regression.sql:94 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[I2b unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:95 failure (message had a NULL part)]'); end if; end;

  -- I3: submit — the verified line goes to PRTCAS, the unverified visit moves to a new draft
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_j := public.submit_subcontractor_invoice(v_inv);
  if (v_j->>'lines')::int is distinct from 1 or (v_j->>'held')::int is distinct from 1 or (v_j->>'receive')::numeric is distinct from 132.84 then fails := fails || coalesce('[I3 ' || v_j::text || '] ', '[subcontractor_design_regression.sql:100 failure (message had a NULL part)]'); end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv);
    fails := fails || coalesce('[I3b submitted twice] ', '[subcontractor_design_regression.sql:103 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_submitted' then fails := fails || coalesce('[I3b unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:104 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;   -- claims are PRTCAS-side rows (RLS)
  select sub_invoice_id into v_inv2 from public.subcontractor_shift_claims where shift_id = v_sb;
  perform set_config('role', 'authenticated', true);
  select string_agg(invoice_number || ':' || status, ',' order by invoice_number) into v_s from public.subcontractor_invoices where entity_id = v_e;
  if v_s is distinct from 'INV-SC-001:submitted,INV-SC-002:draft' or coalesce(v_inv2 = v_inv, true) then fails := fails || coalesce('[I3c invoices ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:109 failure (message had a NULL part)]'); end if;
  begin
    perform public.submit_subcontractor_invoice(v_inv2);
    fails := fails || coalesce('[I3d unverified invoice submitted] ', '[subcontractor_design_regression.sql:112 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'no_verified_visits' then fails := fails || coalesce('[I3d unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:113 failure (message had a NULL part)]'); end if; end;

  -- V1: Shifts & schedule shows the geofence result and the invoice line
  select string_agg(v.geofence || ':' || coalesce(v.invoice_number, '-') || ':' || coalesce(v.amount::text, '-'), ',' order by v.geofence desc)
    into v_s from public.get_my_subcontractor_visits() v where v.shift_id in (v_sa, v_sb);
  if v_s is distinct from 'verified:INV-SC-001:162.00,outside:INV-SC-002:162.00' then fails := fails || coalesce('[V1 ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:118 failure (message had a NULL part)]'); end if;

  -- I4: PRTCAS now has the line to review, and was notified
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_subcontractor_review_claims();
  if v_n <> 1 then fails := fails || coalesce('[I4a PRTCAS queue ' || v_n || '] ', '[subcontractor_design_regression.sql:123 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Subcontractor invoice submitted';
  if v_n <> 1 then fails := fails || coalesce('[I4b PRTCAS not notified] ', '[subcontractor_design_regression.sql:126 failure (message had a NULL part)]'); end if;

  -- O1: onboarding — the subcontractor sends a client; PRTCAS activates; the mirror appears
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_req := public.submit_sub_client_onboarding('Robert Ellis', 'ndis', 'Lawns & access paths', 'Monthly · 1st Thu', 'NDIS core');
  begin
    perform public.submit_sub_client_onboarding('June Okafor', 'chsp', 'Garden safety tidy', null, null, null, null, null, null, 'someone-else/x/file.pdf');
    fails := fails || coalesce('[O1a foreign file path accepted] ', '[subcontractor_design_regression.sql:134 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_file_path' then fails := fails || coalesce('[O1a unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:135 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.withdraw_sub_client_onboarding(v_req);
    fails := fails || coalesce('[O1b other sub withdrew] ', '[subcontractor_design_regression.sql:139 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[O1b unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:140 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.decide_sub_client_onboarding(v_req, true);
    fails := fails || coalesce('[O1c subcontractor activated] ', '[subcontractor_design_regression.sql:143 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[O1c unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:144 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.decide_sub_client_onboarding(v_req, false, null, ' ');
    fails := fails || coalesce('[O1d decline without reason] ', '[subcontractor_design_regression.sql:148 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[O1d unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:149 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.decide_sub_client_onboarding(v_req, true, null, null, -33.8, null, null);
    fails := fails || coalesce('[O1e half a location accepted] ', '[subcontractor_design_regression.sql:152 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_location' then fails := fails || coalesce('[O1e unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:153 failure (message had a NULL part)]'); end if; end;
  v_client := public.decide_sub_client_onboarding(v_req, true, null, null, -33.7550, 150.9870, 120);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.clients where tenant_id = v_t1 and source_participant_id = v_client and deleted_at is null;
  if v_n <> 1 then fails := fails || coalesce('[O2a mirror not created] ', '[subcontractor_design_regression.sql:157 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients where tenant_id = v_t2 and source_participant_id = v_client;
  if v_n <> 0 then fails := fails || coalesce('[O2b other sub got the client] ', '[subcontractor_design_regression.sql:159 failure (message had a NULL part)]'); end if;
  select status into v_s from public.sub_client_onboarding_requests where id = v_req;
  if v_s is distinct from 'activated' then fails := fails || coalesce('[O2c request ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:161 failure (message had a NULL part)]'); end if;
  -- O2e: the location PRTCAS pinned on activation is on the participant and its mirror
  select string_agg(c.latitude::text || ',' || c.longitude::text || ',' || c.geofence_radius_meters::text, '|' order by c.tenant_id = v_t desc)
    into v_s from public.clients c where c.id = v_client or (c.source_participant_id = v_client and c.tenant_id = v_t1);
  if v_s is distinct from '-33.755,150.987,120|-33.755,150.987,120' then fails := fails || coalesce('[O2e location ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:165 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_own and title = 'Client activated';
  if v_n <> 1 then fails := fails || coalesce('[O2d subcontractor not told] ', '[subcontractor_design_regression.sql:167 failure (message had a NULL part)]'); end if;

  -- MS1: a message to PRTCAS operations lands in PRTCAS's tenant with its manager on the thread
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_thread := public.send_subcontractor_message(null, 'When is the next remittance run?');
  perform set_config('role', 'postgres', true); reset role;
  select tenant_id = v_t into v_b from public.message_threads where id = v_thread;
  if v_b is distinct from true then fails := fails || coalesce('[MS1a thread not in PRTCAS tenant] ', '[subcontractor_design_regression.sql:175 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.thread_participants where thread_id = v_thread and user_id = v_mgr;
  if v_n <> 1 then fails := fails || coalesce('[MS1b PRTCAS manager not on thread] ', '[subcontractor_design_regression.sql:177 failure (message had a NULL part)]'); end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type, created_at)
  values (v_t, v_thread, v_mgr, public._msg_encode('Tonight — INV-SC-001 is approved.'), 'text', now() + interval '1 second');

  -- MS2: the reply shows as unread from "PRTCAS operations"; opening it marks it read
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select t.from_name || '|' || t.from_kind || '|' || t.last_message || '|' || t.unread || '|' || t.awaiting_reply into v_s
    from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from 'PRTCAS operations|prtcas|Tonight — INV-SC-001 is approved.|1|true' then fails := fails || coalesce('[MS2a ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:186 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_subcontractor_thread_messages(v_thread);
  if v_n <> 2 then fails := fails || coalesce('[MS2b messages ' || v_n || '] ', '[subcontractor_design_regression.sql:188 failure (message had a NULL part)]'); end if;
  select t.unread into v_n from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_n is distinct from 0 then fails := fails || coalesce('[MS2c still unread ' || coalesce(v_n::text, 'null') || '] ', '[subcontractor_design_regression.sql:190 failure (message had a NULL part)]'); end if;

  -- MS3: another subcontractor cannot read or post to it
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.send_subcontractor_message(v_thread, 'hello');
    fails := fails || coalesce('[MS3a outsider posted] ', '[subcontractor_design_regression.sql:196 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || coalesce('[MS3a unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:197 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.get_my_subcontractor_thread_messages(v_thread);
    fails := fails || coalesce('[MS3b outsider read] ', '[subcontractor_design_regression.sql:200 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || coalesce('[MS3b unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:201 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- G1: a stored is_within_geofence flag never makes a visit billable — only the coordinates do
  update public.client_attendance set is_within_geofence = true where shift_id = v_sb;
  if public._sub_visit_geofence(v_sb) is distinct from 'outside' then fails := fails || coalesce('[G1 flag trusted: ' || coalesce(public._sub_visit_geofence(v_sb), 'null') || '] ', '[subcontractor_design_regression.sql:206 failure (message had a NULL part)]'); end if;
  -- G2: check-in coordinates on a subcontracted visit cannot be rewritten
  begin
    update public.client_attendance set check_in_lat = -33.7901, check_in_lng = 150.9901 where shift_id = v_sb;
    fails := fails || coalesce('[G2 check-in location rewritten] ', '[subcontractor_design_regression.sql:210 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'checkin_location_locked' then fails := fails || coalesce('[G2 unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:211 failure (message had a NULL part)]'); end if; end;

  -- S1: the service scope of a client comes from the onboarding request PRTCAS activated
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select sc.service || '|' || coalesce(sc.funding, '-') || '|' || coalesce(sc.schedule, '-') || '|' || sc.source into v_s
    from public.get_my_subcontractor_client_scopes() sc
    join public.clients m on m.id = sc.client_id where m.source_participant_id = v_client;
  if v_s is distinct from 'Lawns & access paths|NDIS core|Monthly · 1st Thu|onboarding' then fails := fails || coalesce('[S1 ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:219 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_client_scopes();
  if v_n <> 0 then fails := fails || coalesce('[S2 other sub sees scopes ' || v_n || '] ', '[subcontractor_design_regression.sql:222 failure (message had a NULL part)]'); end if;

  -- L1: PRTCAS sees a subcontracted participant with no location and can pin it; the mirror follows
  perform set_config('role', 'postgres', true); reset role;
  insert into public.clients (tenant_id, name, segment, status, address) values (v_t, 'June Okafor', 'aged_care', 'active', '4 Pine St, Northmead') returning id into v_p2;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_pr, v_p2, 'active');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select string_agg(ml.client_name || ':' || ml.subcontractors, ',') into v_s from public.get_subcontracted_clients_missing_location() ml;
  if v_s is distinct from 'June Okafor:GreenLeaf Gardens' then fails := fails || coalesce('[L1a missing ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:231 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_subcontracted_clients_missing_location();
  if v_n <> 0 then fails := fails || coalesce('[L1b subcontractor sees PRTCAS list ' || v_n || '] ', '[subcontractor_design_regression.sql:234 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_participant_service_location(v_p2, -33.79, 150.99, 100);
    fails := fails || coalesce('[L1c subcontractor set a location] ', '[subcontractor_design_regression.sql:237 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[L1c unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:238 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.set_participant_service_location(v_p2, -33.7812, 150.9934, 80);
  select count(*) into v_n from public.get_subcontracted_clients_missing_location();
  if v_n <> 0 then fails := fails || coalesce('[L1d still listed] ', '[subcontractor_design_regression.sql:242 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select latitude::text || ',' || geofence_radius_meters::text into v_s from public.clients where tenant_id = v_t1 and source_participant_id = v_p2;
  if v_s is distinct from '-33.7812,80' then fails := fails || coalesce('[L1e mirror ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:245 failure (message had a NULL part)]'); end if;

  -- P1: My portals reads the participant's family portal users; the subcontractor may suspend one
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, verified_at)
  values (v_t, v_p, 'tom.hale@example.test', 'Tom Hale', 'son', true, now()) returning id into v_fam;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select string_agg(pu.kind || ':' || pu.user_name || ':' || pu.status, ',' order by pu.kind, pu.user_name) into v_s
    from public.get_my_subcontractor_portal_users() pu where pu.client_name = 'Margaret Hale';
  if v_s is distinct from 'client:Margaret Hale:none,family:Tom Hale:active' then fails := fails || coalesce('[P1a ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:254 failure (message had a NULL part)]'); end if;
  perform public.set_subcontractor_family_access(v_fam, false);
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.set_subcontractor_family_access(v_fam, true);
    fails := fails || coalesce('[P1b other sub changed family access] ', '[subcontractor_design_regression.sql:259 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[P1b unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:260 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.get_my_subcontractor_portal_users();
  if v_n <> 0 then fails := fails || coalesce('[P1c other sub sees portal users ' || v_n || '] ', '[subcontractor_design_regression.sql:262 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select is_active into v_b from public.family_portal_users where id = v_fam;
  if v_b is distinct from false then fails := fails || coalesce('[P1d not suspended] ', '[subcontractor_design_regression.sql:265 failure (message had a NULL part)]'); end if;

  -- W1: messaging a worker opens (then reuses) a one-to-one thread in the subcontractor's tenant
  v_wk := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_wk, 'sd-wk-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wk, v_t1, 'Sam Whitaker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  update public.employees set user_id = v_wk where id = v_emp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t1, 'Leo Marsh', true, current_date - 10) returning id into v_emp2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_thread2 := public.start_subcontractor_worker_thread(v_emp, 'Can you take Tuesday?');
  if public.start_subcontractor_worker_thread(v_emp, 'Also Friday?') is distinct from v_thread2 then fails := fails || coalesce('[W1a thread not reused] ', '[subcontractor_design_regression.sql:278 failure (message had a NULL part)]'); end if;
  select t.from_name || '|' || t.from_kind into v_s from public.get_my_subcontractor_threads() t where t.id = v_thread2;
  if v_s is distinct from 'Sam Whitaker|worker' then fails := fails || coalesce('[W1b ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:280 failure (message had a NULL part)]'); end if;
  begin
    perform public.start_subcontractor_worker_thread(v_emp2, 'hello');
    fails := fails || coalesce('[W1c messaged a worker with no login] ', '[subcontractor_design_regression.sql:283 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'worker_has_no_login' then fails := fails || coalesce('[W1c unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:284 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_worker_thread(v_emp, 'hello');
    fails := fails || coalesce('[W1d other sub messaged the worker] ', '[subcontractor_design_regression.sql:288 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'worker_has_no_login' then fails := fails || coalesce('[W1d unexpected: ' || sqlerrm || '] ', '[subcontractor_design_regression.sql:289 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.message_threads mt where mt.id = v_thread2 and mt.tenant_id = v_t1;
  if v_n <> 1 then fails := fails || coalesce('[W1e thread not in the subcontractor tenant] ', '[subcontractor_design_regression.sql:292 failure (message had a NULL part)]'); end if;

  -- A1: an invoice to PRTCAS posts to the subcontractor's accounting only once PRTCAS priced it
  select count(*) into v_n from public.accounting_subcontractor_invoices_to_push(v_t1);
  if v_n <> 0 then fails := fails || coalesce('[A1a pushed before review ' || v_n || '] ', '[subcontractor_design_regression.sql:296 failure (message had a NULL part)]'); end if;
  select id into v_claim from public.subcontractor_shift_claims where shift_id = v_sa;
  -- A mirror claim is signed by two different people (20261029120000): the manager gives the coordinator leg and a
  -- PRTCAS operator (company_admin of the platform tenant) the PRTCAS leg, at the same amount. Billing it needs the
  -- participant's claimable engagement as at the service date.
  v_op := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_op, 'sd-op-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_op, v_t, 'PRTCAS Operator')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_op, 'company_admin') on conflict do nothing;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_p, 'aged_care', 'aged_care', 'active', v_d - 30, v_d + 300, 50000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, status, effective_from, reason)
  values (v_t, v_plan, v_p, 1, 'aged_care.sah', 'aged_care', 'active', v_d - 30, 'regression fixture');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.review_subcontractor_claim(v_claim, 'authorize', 170);
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.review_subcontractor_claim(v_claim, 'authorize', 170);
  perform set_config('role', 'postgres', true); reset role;
  select a.invoice_number || '|' || a.contact_name || '|' || jsonb_array_length(a.lines) || '|' || (a.lines->0->>'quantity') || '|' || (a.lines->0->>'unit_price')
    into v_s from public.accounting_subcontractor_invoices_to_push(v_t1) a;
  if v_s is distinct from 'INV-SC-001|SD PRTCAS|1|2.00|85.00' then fails := fails || coalesce('[A1b ' || coalesce(v_s, 'null') || '] ', '[subcontractor_design_regression.sql:319 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.accounting_subcontractor_invoices_to_push(v_t2);
  if v_n <> 0 then fails := fails || coalesce('[A1c other tenant got it] ', '[subcontractor_design_regression.sql:321 failure (message had a NULL part)]'); end if;
  perform public.mark_subcontractor_invoice_synced(v_inv, 'ext-1', 'xero');
  select count(*) into v_n from public.accounting_subcontractor_invoices_to_push(v_t1);
  if v_n <> 0 then fails := fails || coalesce('[A1d pushed twice] ', '[subcontractor_design_regression.sql:324 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  begin
    perform public.accounting_subcontractor_invoices_to_push(v_t1);
    fails := fails || coalesce('[A1e authenticated read the push queue] ', '[subcontractor_design_regression.sql:329 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then
    raise exception 'SUBCONTRACTOR DESIGN REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'subcontractor design regression: all checks passed';
end $$;

rollback;
