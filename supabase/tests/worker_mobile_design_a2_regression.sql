-- Worker app to the design, part A2 (20260927180000): invite preview, mobile codes, onboarding
-- details, password sign-in → phone session, PIN set, change requests without a login.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_emp uuid; v_mgr uuid; v_worker_user uuid; v_tok text; v_inv text := 'tok-' || md5(random()::text);
  v_j jsonb; v_s text; v_b boolean; v_n int; r record;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'a2-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.employees (tenant_id, full_name, email, phone, is_active) values (v_t, 'Alice Johnson', 'alice@example.test', '0412 336 902', true) returning id into v_emp;

  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'a2m-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'David Nguyen') on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.worker_mobile_invites (tenant_id, employee_id, invite_token, email_sent_to, expires_at, created_by)
  values (v_t, v_emp, v_inv, 'alice@example.test', now() + interval '3 days', v_mgr);

  -- P1: preview — unverified provider shows ProtectorCare; inviter and masked mobile
  v_j := public.worker_mobile_invite_preview(v_inv);
  if v_j->>'provider_name' is distinct from 'ProtectorCare' or v_j->>'first_name' is distinct from 'Alice'
     or v_j->>'inviter_name' is distinct from 'David Nguyen' or v_j->>'inviter_role' is distinct from 'Provider Manager'
     or v_j->>'phone_mask' is distinct from '0412 ··· 902' or (v_j->>'needs_payroll')::boolean is distinct from true then
    fails := fails || coalesce('[P1 ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a2_regression.sql:29 failure (message had a NULL part)]');
  end if;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  if public.worker_mobile_invite_preview(v_inv)->>'provider_name' is distinct from 'Harbour Care' then fails := fails || coalesce('[P2 verified brand] ', '[worker_mobile_design_a2_regression.sql:32 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_invite_preview('nope');
    fails := fails || coalesce('[P3 bad token accepted] ', '[worker_mobile_design_a2_regression.sql:35 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_or_expired' then fails := fails || coalesce('[P3 ' || sqlerrm || '] ', '[worker_mobile_design_a2_regression.sql:36 failure (message had a NULL part)]'); end if; end;

  -- C1: code issue → wrong code counts an attempt → right code verifies
  v_s := public.worker_mobile_invite_code_issue(v_inv, 'hash-right');
  if v_s is distinct from '0412 336 902' then fails := fails || coalesce('[C1 phone ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_a2_regression.sql:40 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_invite_code_issue(v_inv, 'hash-again');
    fails := fails || coalesce('[C2 resend not throttled] ', '[worker_mobile_design_a2_regression.sql:43 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'code_recently_sent' then fails := fails || coalesce('[C2 ' || sqlerrm || '] ', '[worker_mobile_design_a2_regression.sql:44 failure (message had a NULL part)]'); end if; end;
  if coalesce(public.worker_mobile_invite_code_verify(v_inv, 'hash-wrong'), true) then fails := fails || coalesce('[C3 wrong code accepted] ', '[worker_mobile_design_a2_regression.sql:45 failure (message had a NULL part)]'); end if;
  if not coalesce(public.worker_mobile_invite_code_verify(v_inv, 'hash-right'), false) then fails := fails || coalesce('[C4 right code rejected] ', '[worker_mobile_design_a2_regression.sql:46 failure (message had a NULL part)]'); end if;
  if (public.worker_mobile_invite_preview(v_inv)->>'mobile_verified')::boolean is distinct from true then fails := fails || coalesce('[C5 not verified] ', '[worker_mobile_design_a2_regression.sql:47 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.worker_mobile_invite_code_verify(text, text)', 'execute') then fails := fails || coalesce('[C6 anon can verify] ', '[worker_mobile_design_a2_regression.sql:48 failure (message had a NULL part)]'); end if;

  -- O1: complete setup, then save onboarding details (audited)
  select session_token into v_tok from public.worker_mobile_complete_setup(v_inv, 'pbkdf2$200000$aa', '{}'::jsonb);
  perform public.worker_mobile_save_onboarding(v_tok, 'Alice M Johnson', date '1994-03-14', 'alice.j@example.test', '0412 000 111');
  select full_name || '|' || date_of_birth || '|' || email || '|' || phone into v_s from public.employees where id = v_emp;
  if v_s is distinct from 'Alice M Johnson|1994-03-14|alice.j@example.test|0412 000 111' then fails := fails || coalesce('[O1 ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_a2_regression.sql:54 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_emp and action = 'worker_onboarding_details') then fails := fails || coalesce('[O2 no audit] ', '[worker_mobile_design_a2_regression.sql:55 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_save_onboarding(v_tok, 'Alice', date '2020-01-01', 'alice.j@example.test', null);
    fails := fails || coalesce('[O3 child dob accepted] ', '[worker_mobile_design_a2_regression.sql:58 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_dob' then fails := fails || coalesce('[O3 ' || sqlerrm || '] ', '[worker_mobile_design_a2_regression.sql:59 failure (message had a NULL part)]'); end if; end;
  update public.worker_mobile_invites set used_at = now() - interval '2 days' where invite_token = v_inv;
  begin
    perform public.worker_mobile_save_onboarding(v_tok, 'Alice', null, 'alice.j@example.test', null);
    fails := fails || coalesce('[O4 onboarding never closes] ', '[worker_mobile_design_a2_regression.sql:63 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'onboarding_closed' then fails := fails || coalesce('[O4 ' || sqlerrm || '] ', '[worker_mobile_design_a2_regression.sql:64 failure (message had a NULL part)]'); end if; end;

  -- R1: a phone-only worker (no login) can send bank details for approval
  perform public.worker_mobile_request_profile_change(v_tok, 'bank', '{"bank_bsb":"062-000","bank_account_number":"12846082","bank_account_name":"Alice Johnson"}'::jsonb);
  select count(*) into v_n from public.profile_change_requests where employee_id = v_emp and field_section = 'bank' and status = 'pending' and requested_by is null;
  if v_n is distinct from 1 then fails := fails || coalesce('[R1 ' || v_n || '] ', '[worker_mobile_design_a2_regression.sql:69 failure (message had a NULL part)]'); end if;

  -- L1: password sign-in → phone session; PIN set for this phone
  v_worker_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_worker_user, 'a2w-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  update public.employees set user_id = v_worker_user where id = v_emp;
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker_user, 'role', 'authenticated')::text, true);
  select * into r from public.worker_mobile_session_from_login('{}'::jsonb);
  if r.employee_id is distinct from v_emp or r.has_pin is distinct from true or r.session_token is null then fails := fails || coalesce('[L1 ' || coalesce(r::text, 'null') || '] ', '[worker_mobile_design_a2_regression.sql:78 failure (message had a NULL part)]'); end if;
  perform public.worker_mobile_set_pin(r.session_token, 'pbkdf2$200000$bb');
  if (select pin_hash from public.worker_mobile_credentials where employee_id = v_emp) is distinct from 'pbkdf2$200000$bb' then fails := fails || coalesce('[L2 pin not set] ', '[worker_mobile_design_a2_regression.sql:80 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.worker_mobile_session_from_login('{}'::jsonb);
    fails := fails || coalesce('[L3 non-worker got a session] ', '[worker_mobile_design_a2_regression.sql:84 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_worker' then fails := fails || coalesce('[L3 ' || sqlerrm || '] ', '[worker_mobile_design_a2_regression.sql:85 failure (message had a NULL part)]'); end if; end;
  if has_function_privilege('anon', 'public.worker_mobile_set_pin(text, text)', 'execute') then fails := fails || coalesce('[L4 anon can set pin] ', '[worker_mobile_design_a2_regression.sql:86 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  if fails is distinct from '' then raise exception 'worker mobile design A2 regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker mobile design A2 regression: all checks passed';
end $$;

rollback;
