-- Mobile portals to the Worker design (20260928150000): participant / family / coordinator phone
-- portals — consent-gated family access, request → approve → auto-match → re-offer, the 48h
-- cancellation policy, self-managed invoice approve/query, messages, visit sign-off, tenant isolation.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_c uuid; v_c2 uuid; v_pm_c uuid; v_emp_a uuid; v_emp_b uuid; v_part uuid; v_fam uuid; v_coord uuid; v_other uuid;
  v_fu uuid; v_sh_done uuid; v_sh_soon uuid; v_sh_later uuid; v_sh_other uuid; v_inv1 uuid; v_inv2 uuid; v_note uuid;
  v_pmu uuid; v_sh_pm uuid; v_j jsonb; v_r jsonb; v_req uuid; v_req2 uuid; v_shift uuid; v_offer uuid; v_n int; v_s text; v_thread uuid; v_today date;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'mp-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Care', 'mp2-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_today := (now() at time zone public.tenant_tz(v_t))::date;

  -- people
  v_part := gen_random_uuid(); v_fam := gen_random_uuid(); v_coord := gen_random_uuid(); v_other := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_part,  'mp-sarah-'  || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_fam,   'mp-karen-'  || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_coord, 'mp-grace-'  || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_other, 'mp-other-'  || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_coord, v_t, 'Grace Kim') on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.profiles (id, tenant_id, full_name) values (v_other, v_t2, 'Olivia Other') on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_coord, 'manager'), (v_other, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, plan_management_type)
  values (v_t, 'Sarah Mitchell', 'ndis', 'active', (select email from auth.users where id = v_part), 'self_managed') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type)
  values (v_t, 'Peter Plan', 'ndis', 'active', 'plan_managed') returning id into v_pm_c;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'Other Client', 'ndis', 'active') returning id into v_c2;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active)
  values (v_t, v_c, (select email from auth.users where id = v_fam), 'Karen Mitchell', 'Mother', true) returning id into v_fu;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_coord, v_c, true), (v_t, v_coord, v_pm_c, true);
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t2, v_other, v_c2, true);

  insert into public.employees (tenant_id, full_name, is_active, hire_date, schads_employment_type, onboarding_status)
  values (v_t, 'Alice Johnson', true, current_date - 400, 'part_time', 'approved') returning id into v_emp_a;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, schads_employment_type, onboarding_status)
  values (v_t, 'Ben Carter', true, current_date - 300, 'part_time', 'approved') returning id into v_emp_b;

  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, allocated_amount, spent_amount, committed_amount, is_active, effective_from, effective_until)
  values (v_t, v_c, 'ndis', 'Community access', 10000, 2500, 0, true, v_today - 100, v_today + 265),
         (v_t, v_pm_c, 'ndis', 'Daily activities', 20000, 5000, 0, true, v_today - 100, v_today + 265);

  -- Alice is Sarah's regular worker: a completed visit last week with a progress note.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_emp_a, v_today - 3, '10:00', '13:00', 'completed', 'Community access') returning id into v_sh_done;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (v_t, v_c, v_emp_a::text, 'progress', 'Sarah chose two library books independently.' || e'\n\nWellbeing: mood good · meals ate well', v_sh_done)
  returning id into v_note;

  -- C1: participant context claims the login and lists Karen as a pending consent.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is distinct from 'participant' or jsonb_array_length(v_j->'consent_pending') is distinct from 1
     or v_j->>'funding' is distinct from 'self_managed' or v_j->>'coordinator' is distinct from 'Grace Kim' then
    fails := fails || coalesce('[C1 ' || v_j::text || '] ', '[mobile_portals_regression.sql:61 failure (message had a NULL part)]');
  end if;

  -- C2: family starts care-updates only — budget, requests and cancelling are refused.
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is distinct from 'family' or v_j->>'scope' is distinct from 'care' then fails := fails || coalesce('[C2 ' || v_j::text || '] ', '[mobile_portals_regression.sql:67 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_budget(); fails := fails || coalesce('[C2 budget allowed] ', '[mobile_portals_regression.sql:68 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[C2 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:69 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_service('Community access', v_today + 5, '10:00', '12:00'); fails := fails || coalesce('[C2 request allowed] ', '[mobile_portals_regression.sql:70 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[C2r ' || sqlerrm || '] ', '[mobile_portals_regression.sql:71 failure (message had a NULL part)]'); end if; end;
  -- Nothing clinical before the participant has chosen what to share.
  if jsonb_array_length(public.mportal_notes()) <> 0 or public.mportal_home()->'wellbeing' is distinct from 'null'::jsonb then fails := fails || coalesce('[C2 notes before consent] ', '[mobile_portals_regression.sql:73 failure (message had a NULL part)]'); end if;
  -- Family can't change their own access.
  begin perform public.mportal_set_family_access(v_fu, 'full'); fails := fails || coalesce('[C2 self-grant] ', '[mobile_portals_regression.sql:75 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[C2g ' || sqlerrm || '] ', '[mobile_portals_regression.sql:76 failure (message had a NULL part)]'); end if; end;

  -- C3: the participant grants full access; a second choice supersedes the first consent record.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_set_family_access(v_fu, 'care');
  perform public.mportal_set_family_access(v_fu, 'full');
  select count(*) into v_n from public.client_consents where client_id = v_c and consent_type = 'family_portal_access' and revoked_at is null;
  if v_n <> 1 or (select access_scope from public.family_portal_users where id = v_fu) is distinct from 'full' then fails := fails || coalesce('[C3 ' || v_n || '] ', '[mobile_portals_regression.sql:83 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(public.mportal_context()->'consent_pending') <> 0 then fails := fails || coalesce('[C3 still pending] ', '[mobile_portals_regression.sql:84 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.mportal_notes()) is distinct from 1 then fails := fails || coalesce('[C3 family notes after consent] ', '[mobile_portals_regression.sql:86 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);

  -- H1: home lists plan services and the wellbeing summary.
  v_j := public.mportal_home();
  if not coalesce(v_j->'services' ? 'Community access', false) or (v_j->'wellbeing'->>'mood_good')::int is distinct from 1 or jsonb_array_length(v_j->'buckets') is distinct from 1 then
    fails := fails || coalesce('[H1 ' || v_j::text || '] ', '[mobile_portals_regression.sql:92 failure (message had a NULL part)]');
  end if;
  if jsonb_array_length(public.mportal_notes()) is distinct from 1 then fails := fails || coalesce('[H2 notes] ', '[mobile_portals_regression.sql:94 failure (message had a NULL part)]'); end if;

  -- R1: only plan services can be requested; a valid request waits for the coordinator.
  begin perform public.mportal_request_service('Gardening', v_today + 5, '10:00', '12:00'); fails := fails || coalesce('[R1 off-plan accepted] ', '[mobile_portals_regression.sql:97 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'service_not_in_plan' then fails := fails || coalesce('[R1 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:98 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_r := public.mportal_request_service('Community access', v_today + 5, '10:00', '12:00', 'Quiet activity please');
  v_req := (v_r->>'id')::uuid;
  if v_r->>'stage' is distinct from 'sent' or v_r->>'requested_by' is distinct from 'family' then fails := fails || coalesce('[R1 ' || v_r::text || '] ', '[mobile_portals_regression.sql:102 failure (message had a NULL part)]'); end if;

  -- R2: the coordinator sees it and approves → a shift is created and offered to Alice (regular worker first).
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  v_j := public.mportal_coord_home();
  if (v_j->'stats'->>'participants')::int is distinct from 2 or jsonb_array_length(v_j->'requests') is distinct from 1 then fails := fails || coalesce('[R2 home ' || v_j::text || '] ', '[mobile_portals_regression.sql:107 failure (message had a NULL part)]'); end if;
  v_r := public.mportal_coord_decide_request(v_req, true, null);
  v_shift := (v_r->>'shift_id')::uuid;
  if v_r->>'stage' is distinct from 'matched' or v_r->>'worker' is distinct from 'Alice Johnson' or v_shift is null then fails := fails || coalesce('[R2 ' || v_r::text || '] ', '[mobile_portals_regression.sql:110 failure (message had a NULL part)]'); end if;

  -- R3: Alice declines → the next best match (Ben) is offered automatically.
  select id into v_offer from public.shift_offers where shift_id = v_shift and offered_to_employee_id = v_emp_a and status = 'pending';
  perform public._respond_shift_offer_as(v_emp_a, null, v_offer, false);
  select count(*) into v_n from public.shift_offers where shift_id = v_shift and offered_to_employee_id = v_emp_b and status = 'pending';
  if v_n <> 1 then fails := fails || coalesce('[R3 no re-offer] ', '[mobile_portals_regression.sql:116 failure (message had a NULL part)]'); end if;
  select id into v_offer from public.shift_offers where shift_id = v_shift and offered_to_employee_id = v_emp_b and status = 'pending';
  perform public._respond_shift_offer_as(v_emp_b, null, v_offer, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select x into v_r from jsonb_array_elements(public.mportal_home()->'requests') x where x->>'id' = v_req::text;
  if v_r->>'stage' is distinct from 'scheduled' or v_r->>'worker' is distinct from 'Ben Carter' then fails := fails || coalesce('[R3 ' || coalesce(v_r::text, 'null') || '] ', '[mobile_portals_regression.sql:121 failure (message had a NULL part)]'); end if;

  -- R4: declining needs a note, and the participant sees it.
  v_req2 := (public.mportal_request_service('Community access', v_today + 9, '09:00', '10:00')->>'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin perform public.mportal_coord_decide_request(v_req2, false, ''); fails := fails || coalesce('[R4 no note accepted] ', '[mobile_portals_regression.sql:126 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'note_required' then fails := fails || coalesce('[R4 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:127 failure (message had a NULL part)]'); end if; end;
  v_r := public.mportal_coord_decide_request(v_req2, false, 'Not enough budget this period');
  if v_r->>'stage' is distinct from 'rejected' or v_r->>'decision_note' is distinct from 'Not enough budget this period' then fails := fails || coalesce('[R4 ' || v_r::text || '] ', '[mobile_portals_regression.sql:129 failure (message had a NULL part)]'); end if;

  -- X1: cancelling inside 48h — worker paid, provider asked to decide the charge; outside — nothing.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t, v_c, v_emp_a, v_today + 1, '10:00', '13:00', 'scheduled', 'Community access', 50) returning id into v_sh_soon;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t, v_c, v_emp_a, v_today + 6, '10:00', '12:00', 'scheduled', 'Community access', 50) returning id into v_sh_later;
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_r := public.mportal_cancel_visit(v_sh_soon);
  if (v_r->>'late')::boolean is distinct from true or (v_r->>'fee')::numeric is distinct from 150 or (v_r->>'worker_paid')::boolean is distinct from true then
    fails := fails || coalesce('[X1 ' || v_r::text || '] ', '[mobile_portals_regression.sql:139 failure (message had a NULL part)]');
  end if;
  if (select status from public.client_shifts where id = v_sh_soon) is distinct from 'cancelled'
     or not exists (select 1 from public.cancellation_pay_items where shift_id = v_sh_soon and hours = 3)
     or not exists (select 1 from public.shift_cancellations where shift_id = v_sh_soon and cancelled_by_kind = 'family')
     or not exists (select 1 from public.ops_exceptions o join public.shift_cancellations sc on sc.id::text = o.source_id
                     where sc.shift_id = v_sh_soon and o.type = 'cancellation_payable' and o.status = 'open') then
    fails := fails || coalesce('[X1 records] ', '[mobile_portals_regression.sql:146 failure (message had a NULL part)]');
  end if;
  v_r := public.mportal_cancel_visit(v_sh_later);
  if (v_r->>'late')::boolean is distinct from false or exists (select 1 from public.cancellation_pay_items where shift_id = v_sh_later) then
    fails := fails || coalesce('[X2 ' || v_r::text || '] ', '[mobile_portals_regression.sql:150 failure (message had a NULL part)]');
  end if;
  begin perform public.mportal_cancel_visit(v_sh_later); fails := fails || coalesce('[X3 double cancel] ', '[mobile_portals_regression.sql:152 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'visit_not_cancellable' then fails := fails || coalesce('[X3 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:153 failure (message had a NULL part)]'); end if; end;

  -- I1: self-managed invoices — approve one, query another; the coordinator resolves the query.
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, source_type, source_id, issued_date)
  values (v_t, 'INV-MP-1', 150, 0, 150, 'sent', 'client_shift', v_sh_done, v_today - 2) returning id into v_inv1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_emp_a, v_today - 2, '10:00', '11:00', 'completed', 'Community access') returning id into v_sh_other;
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, source_type, source_id, issued_date)
  values (v_t, 'INV-MP-2', 50, 0, 50, 'sent', 'client_shift', v_sh_other, v_today - 1) returning id into v_inv2;
  v_j := public.mportal_budget();
  if v_j->>'funding' is distinct from 'self_managed' or jsonb_array_length(v_j->'invoices') is distinct from 2 then fails := fails || coalesce('[I1 ' || v_j::text || '] ', '[mobile_portals_regression.sql:163 failure (message had a NULL part)]'); end if;
  perform public.mportal_invoice_action(v_inv1, 'approve');
  perform public.mportal_invoice_action(v_inv2, 'query', 'Two hours were billed, one was delivered');
  if (select approved_at from public.invoices where id = v_inv1) is null or (select status::text from public.invoices where id = v_inv2) is distinct from 'disputed' then
    fails := fails || coalesce('[I1 actions] ', '[mobile_portals_regression.sql:167 failure (message had a NULL part)]');
  end if;
  begin perform public.mportal_invoice_action(v_inv1, 'approve'); fails := fails || coalesce('[I2 double approve] ', '[mobile_portals_regression.sql:169 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invoice_not_awaiting_approval' then fails := fails || coalesce('[I2 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:170 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  v_j := public.mportal_coord_approvals();
  if jsonb_array_length(v_j->'invoices') is distinct from 1 then fails := fails || coalesce('[I3 ' || (v_j->'invoices')::text || '] ', '[mobile_portals_regression.sql:173 failure (message had a NULL part)]'); end if;
  perform public.mportal_coord_resolve_invoice(v_inv2, 'Corrected to one hour');
  if (select status::text from public.invoices where id = v_inv2) is distinct from 'sent' then fails := fails || coalesce('[I3 resolve] ', '[mobile_portals_regression.sql:175 failure (message had a NULL part)]'); end if;

  -- N1: visit sign-off — the unreviewed note is waiting; satisfied + saved copies it to the record.
  if jsonb_array_length(v_j->'reviews') is distinct from 1 then fails := fails || coalesce('[N1 ' || (v_j->'reviews')::text || '] ', '[mobile_portals_regression.sql:178 failure (message had a NULL part)]'); end if;
  v_r := public.mportal_coord_review_note(v_note, 'satisfied', true);
  if v_r->>'saved_note' is null or jsonb_array_length(public.mportal_coord_approvals()->'reviews') <> 0 then fails := fails || coalesce('[N1 ' || v_r::text || '] ', '[mobile_portals_regression.sql:180 failure (message had a NULL part)]'); end if;
  if coalesce(jsonb_array_length(public.mportal_coord_approvals()->'done'), 0) < 3 then fails := fails || coalesce('[N2 done] ', '[mobile_portals_regression.sql:181 failure (message had a NULL part)]'); end if;
  v_j := public.mportal_coord_case(v_c);
  if jsonb_array_length(v_j->'notes') is distinct from 1 or v_j->'update' is distinct from 'null'::jsonb then fails := fails || coalesce('[N3 ' || v_j::text || '] ', '[mobile_portals_regression.sql:183 failure (message had a NULL part)]'); end if;

  -- M1: messages — the participant's first message opens a thread with the coordinator.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_thread := public.mportal_send_message('Hi Grace, can Alice bring the library card?');
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  select x->>'name' || '|' || (x->>'role') into v_s from jsonb_array_elements(public.mportal_coord_threads()) x where (x->>'id')::uuid = v_thread;
  if v_s is distinct from 'Sarah Mitchell|Participant' then fails := fails || coalesce('[M1 ' || coalesce(v_s, 'null') || '] ', '[mobile_portals_regression.sql:190 failure (message had a NULL part)]'); end if;
  perform public.mportal_send_message('Of course — I will let Alice know.', v_thread);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_messages();
  if jsonb_array_length(v_j->'messages') <> 2 or (v_j->'messages'->0->>'mine')::boolean is distinct from true
     or v_j->'messages'->1->>'sender' is distinct from 'Grace Kim' then fails := fails || coalesce('[M2 ' || v_j::text || '] ', '[mobile_portals_regression.sql:195 failure (message had a NULL part)]'); end if;

  -- P1: plan-managed budgets never carry dollar figures.
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  if exists (select 1 from jsonb_array_elements(public.mportal_coord_caseload()) x where x->>'id' = v_pm_c::text and x->>'funding' is distinct from 'plan_managed') then
    fails := fails || coalesce('[P1 funding] ', '[mobile_portals_regression.sql:200 failure (message had a NULL part)]');
  end if;

  -- O1: onboarding from the phone puts the new participant on the caseload.
  perform public.mportal_coord_onboard('Robert Hale', 'Support at Home');
  select count(*) into v_n from jsonb_array_elements(public.mportal_coord_caseload()) x where x->>'name' = 'Robert Hale' and x->>'segment' = 'aged_care';
  if v_n <> 1 then fails := fails || coalesce('[O1] ', '[mobile_portals_regression.sql:206 failure (message had a NULL part)]'); end if;

  -- G1: the sharing choice can't be changed by a direct table write (only through the consent RPC).
  begin update public.family_portal_users set access_scope = 'care' where id = v_fu; fails := fails || coalesce('[G1 direct write allowed] ', '[mobile_portals_regression.sql:209 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'use_mportal_set_family_access' then fails := fails || coalesce('[G1 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:210 failure (message had a NULL part)]'); end if; end;
  insert into public.family_portal_users (tenant_id, client_id, email, name, is_active, access_scope, access_scope_set_at)
  values (v_t, v_c, 'mp-sneaky@example.test', 'Sneaky Contact', true, 'full', now()) returning id into v_offer;
  if (select access_scope || coalesce(access_scope_set_at::text, '') from public.family_portal_users where id = v_offer) is distinct from 'care' then
    fails := fails || coalesce('[G1 insert widened access] ', '[mobile_portals_regression.sql:214 failure (message had a NULL part)]');
  end if;

  -- S1: an offer nobody answers lapses, and the next best match is offered automatically.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_req2 := (public.mportal_request_service('Community access', v_today + 12, '14:00', '15:00')->>'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  v_shift := (public.mportal_coord_decide_request(v_req2, true, null)->>'shift_id')::uuid;
  update public.shift_offers set expires_at = now() - interval '1 minute' where shift_id = v_shift and status = 'pending';
  if public.mportal_lapse_stale_offers() < 1 then fails := fails || coalesce('[S1 nothing lapsed] ', '[mobile_portals_regression.sql:223 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_offers where shift_id = v_shift and status = 'pending';
  if v_n <> 1 or (select count(*) from public.shift_offers where shift_id = v_shift and status = 'expired') <> 1 then
    fails := fails || coalesce('[S1 no re-offer after lapse: ' || v_n || '] ', '[mobile_portals_regression.sql:226 failure (message had a NULL part)]');
  end if;

  -- IM1: import from another system — new names added to the caseload, existing and blank ones skipped.
  v_j := public.mportal_coord_import('[{"name":"Robert Hale","funding":"NDIS"},{"name":"Nina New","funding":"CHSP"},{"name":"x"}]'::jsonb);
  if (v_j->>'added')::int is distinct from 1 or jsonb_array_length(v_j->'skipped') is distinct from 2 then fails := fails || coalesce('[IM1 ' || v_j::text || '] ', '[mobile_portals_regression.sql:231 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from jsonb_array_elements(public.mportal_coord_caseload()) x where x->>'name' = 'Nina New' and x->>'segment' = 'aged_care') then
    fails := fails || coalesce('[IM1 not on caseload] ', '[mobile_portals_regression.sql:233 failure (message had a NULL part)]');
  end if;

  -- P2: a plan-managed participant sees no dollar figures — buckets, visit fees or activity.
  v_pmu := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_pmu, 'mp-peter-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated');
  update public.clients set user_id = v_pmu where id = v_pm_c;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t, v_pm_c, v_emp_b, v_today + 1, '06:00', '07:00', 'scheduled', 'Daily activities', 60) returning id into v_sh_pm;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pmu, 'role', 'authenticated')::text, true);
  v_j := public.mportal_home();
  if exists (select 1 from jsonb_array_elements(v_j->'buckets') b where b->'total' <> 'null'::jsonb or b->'used' <> 'null'::jsonb)
     or exists (select 1 from jsonb_array_elements(v_j->'visits') x where x->'fee' <> 'null'::jsonb)
     or jsonb_array_length(v_j->'buckets') is distinct from 1 or jsonb_array_length(v_j->'visits') is distinct from 1 then
    fails := fails || coalesce('[P2 home ' || v_j::text || '] ', '[mobile_portals_regression.sql:248 failure (message had a NULL part)]');
  end if;
  v_j := public.mportal_budget();
  if v_j->>'funding' is distinct from 'plan_managed'
     or exists (select 1 from jsonb_array_elements(v_j->'buckets') b where b->'total' <> 'null'::jsonb) then
    fails := fails || coalesce('[P2 budget ' || v_j::text || '] ', '[mobile_portals_regression.sql:253 failure (message had a NULL part)]');
  end if;
  if (public.mportal_cancel_visit(v_sh_pm))->'fee' <> 'null'::jsonb then fails := fails || coalesce('[P2 cancel fee shown] ', '[mobile_portals_regression.sql:255 failure (message had a NULL part)]'); end if;

  -- T1: tenant isolation — another organisation's coordinator and a stranger get nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  begin perform public.mportal_coord_case(v_c); fails := fails || coalesce('[T1 case leaked] ', '[mobile_portals_regression.sql:259 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || coalesce('[T1 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:260 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_coord_resolve_invoice(v_inv2); fails := fails || coalesce('[T1 invoice] ', '[mobile_portals_regression.sql:261 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invoice_not_found' then fails := fails || coalesce('[T1i ' || sqlerrm || '] ', '[mobile_portals_regression.sql:262 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_coord_cancel_shift(v_shift); fails := fails || coalesce('[T1 cancel] ', '[mobile_portals_regression.sql:263 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'visit_not_found' then fails := fails || coalesce('[T1c ' || sqlerrm || '] ', '[mobile_portals_regression.sql:264 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.mportal_coord_home(); fails := fails || coalesce('[T2 participant as coordinator] ', '[mobile_portals_regression.sql:266 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_coordinator' then fails := fails || coalesce('[T2 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:267 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_cancel_visit(gen_random_uuid()); fails := fails || coalesce('[T3] ', '[mobile_portals_regression.sql:268 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'visit_not_found' then fails := fails || coalesce('[T3 ' || sqlerrm || '] ', '[mobile_portals_regression.sql:269 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);

  if fails is distinct from '' then raise exception 'mobile portals regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'mobile portals regression: all checks passed';
end $$;

rollback;
