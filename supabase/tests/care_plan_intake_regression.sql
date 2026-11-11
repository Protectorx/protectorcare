-- Care-plan intake chain (20260927120000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_c2 uuid; v_admin uuid; v_mgr uuid; v_emp uuid; v_p1 uuid; v_p2 uuid; v_p3 uuid; v_p4 uuid; v_fam uuid;
  v_j jsonb; v_sa uuid; v_n int; v_s text; v_v numeric;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('CI Co', 'ci-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ci-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_emp]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'CI Admin'), (v_mgr, v_t, 'CI Manager'), (v_emp, v_t, 'CI Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_emp, 'employee') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, phone)
  values (v_t, 'CI Client', 'ndis', 'active', 'ci.client@example.test', '0400000000') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'CI Client Two', 'ndis', 'active') returning id into v_c2;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship)
  values (v_t, v_c, 'ci.family@example.test', 'CI Family', 'parent') returning id into v_fam;

  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 20000, 'pending_review') returning id into v_p1;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, item_code, description, allocated_hours, unit_price, allocated_amount, review_status)
  values (v_t, v_p1, 'Core', '01_011_0107_1_1', 'Assistance with self-care', 100, 70.23, 7023, 'pending_review'),
         (v_t, v_p1, 'Capacity', '15_056_0128_1_3', 'Community participation', 50, 70.23, 3511.50, 'pending_review');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_p1, current_date + 7, '09:00', '11:00', 'draft');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c2, 'ndis', 'ndis', current_date, current_date + 365, 5000, 'pending_review') returning id into v_p2;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c2, 'ndis', 'ndis', current_date, current_date + 365, 1000, 'active') returning id into v_p3;

  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c2, 'ndis', 'ndis', current_date, current_date + 365, 800, 'pending_review') returning id into v_p4;

  -- a support worker cannot approve or discard
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_j := public.approve_pending_care_plans(array[v_p1]);
  if coalesce((v_j->0->>'ok')::boolean, true) or v_j->0->>'error' is distinct from 'approver_role_required' then fails := fails || coalesce('[A1 worker approved ' || coalesce(v_j::text, 'null') || '] ', '[care_plan_intake_regression.sql:46 failure (message had a NULL part)]'); end if;
  begin
    perform public.reject_pending_care_plan(v_p4, 'not for workers');
    fails := fails || coalesce('[A2 worker discarded] ', '[care_plan_intake_regression.sql:49 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'approver_role_required' then fails := fails || coalesce('[A2 unexpected: ' || sqlerrm || '] ', '[care_plan_intake_regression.sql:50 failure (message had a NULL part)]'); end if; end;

  -- manager sees the preview and approves (product owner decision: managers approve care plans)
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*), max(agreement_value) filter (where care_plan_id = v_p1) into v_n, v_v
    from public.care_plan_approval_preview(array[v_p1, v_p2, v_p3]);
  if v_n <> 2 then fails := fails || coalesce('[V1 preview rows ' || v_n || '] ', '[care_plan_intake_regression.sql:56 failure (message had a NULL part)]'); end if;
  if v_v is distinct from 10534.50 then fails := fails || coalesce('[V2 preview value ' || coalesce(v_v::text, 'null') || '] ', '[care_plan_intake_regression.sql:57 failure (message had a NULL part)]'); end if;
  perform public.reject_pending_care_plan(v_p4, 'Duplicate upload');
  if exists (select 1 from public.care_plans where id = v_p4 and review_status = 'pending_review') then fails := fails || coalesce('[A3 manager discard had no effect] ', '[care_plan_intake_regression.sql:59 failure (message had a NULL part)]'); end if;

  -- manager approves all: p1 and p2 succeed, p3 (already active) is reported, not fatal
  v_j := public.approve_pending_care_plans(array[v_p1, v_p2, v_p3]);
  if jsonb_array_length(v_j) is distinct from 3 then fails := fails || coalesce('[B1 results ' || coalesce(v_j::text, 'null') || '] ', '[care_plan_intake_regression.sql:63 failure (message had a NULL part)]'); end if;
  if (v_j->0->>'ok')::boolean is not true or (v_j->0->>'shifts_activated')::int is distinct from 1 then fails := fails || coalesce('[B2 p1 ' || coalesce((v_j->0)::text, 'null') || '] ', '[care_plan_intake_regression.sql:64 failure (message had a NULL part)]'); end if;
  if (v_j->1->>'ok')::boolean is not true then fails := fails || coalesce('[B3 p2 ' || coalesce((v_j->1)::text, 'null') || '] ', '[care_plan_intake_regression.sql:65 failure (message had a NULL part)]'); end if;
  if coalesce((v_j->2->>'ok')::boolean, true) or v_j->2->>'error' is distinct from 'not_pending_review' then fails := fails || coalesce('[B4 p3 ' || coalesce((v_j->2)::text, 'null') || '] ', '[care_plan_intake_regression.sql:66 failure (message had a NULL part)]'); end if;
  select string_agg(x->>'kind', ',' order by x->>'kind') into v_s from jsonb_array_elements(v_j->0->'portal_invites') x;
  if v_s is distinct from 'client,family' then fails := fails || coalesce('[B5 invites ' || coalesce(v_s, 'null') || '] ', '[care_plan_intake_regression.sql:68 failure (message had a NULL part)]'); end if;
  if (v_j->0->'portal_invites'->0->>'phone') is distinct from '0400000000' then fails := fails || coalesce('[B6 phone] ', '[care_plan_intake_regression.sql:69 failure (message had a NULL part)]'); end if;

  v_sa := (v_j->0->>'service_agreement_id')::uuid;
  select total_value, jsonb_array_length(lines), status into v_v, v_n, v_s from public.service_agreements where id = v_sa;
  if v_v is distinct from 10534.50 or v_n is distinct from 2 or v_s is distinct from 'draft' then
    fails := fails || coalesce('[S1 agreement ' || coalesce(v_v::text, 'null') || '/' || coalesce(v_n, -1) || '/' || coalesce(v_s, 'null') || '] ', '[care_plan_intake_regression.sql:74 failure (message had a NULL part)]');
  end if;
  -- p2 had no supports: the agreement falls back to the plan budget
  select total_value into v_v from public.service_agreements where care_plan_id = v_p2;
  if v_v is distinct from 5000.00 then fails := fails || coalesce('[S2 fallback ' || coalesce(v_v::text, 'null') || '] ', '[care_plan_intake_regression.sql:78 failure (message had a NULL part)]'); end if;

  -- live plan (manual entry) drafts via the staff RPC; again is idempotent
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.draft_service_agreement_for_plan(v_p3) is distinct from public.draft_service_agreement_for_plan(v_p3) then
    fails := fails || coalesce('[L1 not idempotent] ', '[care_plan_intake_regression.sql:83 failure (message had a NULL part)]');
  end if;
  if jsonb_array_length(public.client_portal_invite_candidates(v_c2)) is distinct from 0 then
    fails := fails || coalesce('[L2 client without email should have no candidates] ', '[care_plan_intake_regression.sql:86 failure (message had a NULL part)]');
  end if;

  -- send, then sign: the signed copy lands in client_documents where onboarding looks
  v_j := public.send_service_agreement(v_sa);
  if v_j->>'status' is distinct from 'sent' then fails := fails || coalesce('[G1 send ' || coalesce(v_j::text, 'null') || '] ', '[care_plan_intake_regression.sql:91 failure (message had a NULL part)]'); end if;
  begin
    perform public.record_service_agreement_signed(v_sa, 'client-docs/' || gen_random_uuid() || '/x.pdf', 'x.pdf');
    fails := fails || coalesce('[G2 foreign path accepted] ', '[care_plan_intake_regression.sql:94 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_file_path' then fails := fails || coalesce('[G2 unexpected: ' || sqlerrm || '] ', '[care_plan_intake_regression.sql:95 failure (message had a NULL part)]'); end if; end;
  v_j := public.record_service_agreement_signed(v_sa, 'client-docs/' || v_t || '/' || v_c || '/signed.pdf', 'Signed.pdf');
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.client_documents where id = (v_j->>'document_id')::uuid
                  and document_type = 'service_agreement' and status = 'signed' and client_id = v_c) then
    fails := fails || coalesce('[G3 signed document not filed] ', '[care_plan_intake_regression.sql:100 failure (message had a NULL part)]');
  end if;
  if (select status from public.service_agreements where id = v_sa) is distinct from 'signed' then fails := fails || coalesce('[G4 not signed] ', '[care_plan_intake_regression.sql:102 failure (message had a NULL part)]'); end if;

  -- direct writes are refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    update public.service_agreements set total_value = 1 where id = v_sa;
    fails := fails || coalesce('[W1 direct update allowed] ', '[care_plan_intake_regression.sql:109 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'care plan intake regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'care plan intake regression: all checks passed';
end $$;

rollback;
