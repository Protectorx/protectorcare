-- Per-user MFA opt-in (20261001040000). Runs in CI against a database built from migrations;
-- everything is rolled back.
--
-- Pins (owner decisions, PR #47):
--   L  an authenticator from earlier forced enrolment, with no opt-in, is NOT stepped up at sign-in —
--      for a company admin and for a platform admin (nobody is forced by role)
--   O  the opt-in is written only by set_my_mfa_enabled(): AAL2 session required both ways; turning on
--      needs a verified factor; on → step-up at the next AAL1 sign-in; off → no step-up; audited;
--      no-op is not a change
--   P  the organisation policy applies regardless of the opt-in, and blocks turning it off
--   R  RLS: a user reads only their own row and cannot write the table directly
--   V  hygiene: definer functions pin search_path; the writer is VOLATILE; auditor write block on the
--      table; anon cannot execute the RPCs

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_plat uuid;
  v_admin uuid; v_w uuid; v_nofac uuid; v_padmin uuid;
  v_j jsonb; v_n int;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('OptIn A', 'optin-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan, is_platform) values ('OptIn Platform', 'optin-p-' || substr(md5(random()::text),1,8), 'enterprise', true) returning id into v_plat;

  v_admin := gen_random_uuid(); v_w := gen_random_uuid(); v_nofac := gen_random_uuid(); v_padmin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'optin-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_w, v_nofac, v_padmin]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'OptIn Admin'), (v_w, v_a, 'OptIn Worker'), (v_nofac, v_a, 'OptIn NoFactor'), (v_padmin, v_plat, 'OptIn Platform Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_w, 'employee'), (v_nofac, 'employee'), (v_padmin, 'platform_admin')
  on conflict do nothing;
  -- Verified TOTP factors, as left behind by the earlier forced enrolment (admin, platform admin) and
  -- by a worker who set one up.
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  select gen_random_uuid(), u, 'legacy-' || substr(md5(random()::text),1,6), 'totp', 'verified', now(), now()
    from unnest(array[v_admin, v_w, v_padmin]) u;

  -- ============================================================================================
  -- L: legacy authenticators are not challenged without an opt-in
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if coalesce((v_j->>'enabled')::boolean, true) or not coalesce((v_j->>'has_verified_factor')::boolean, false) or coalesce((v_j->>'step_up_required')::boolean, true) then
    fails := fails || coalesce('[L1 legacy company admin stepped up / wrong state: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:51 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if coalesce((v_j->>'step_up_required')::boolean, true) or coalesce((v_j->>'org_requires')::boolean, true) then
    fails := fails || coalesce('[L2 platform admin forced: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:56 failure (message had a NULL part)]');
  end if;

  -- ============================================================================================
  -- O: opting in and out
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.set_my_mfa_enabled(true);
    fails := fails || coalesce('[O1 opted in at aal1] ', '[user_mfa_opt_in_regression.sql:65 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[O1 unexpected: ' || sqlerrm || '] ', '[user_mfa_opt_in_regression.sql:66 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.set_my_mfa_enabled(null);
    fails := fails || coalesce('[O1b null accepted] ', '[user_mfa_opt_in_regression.sql:69 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid' then fails := fails || coalesce('[O1b unexpected: ' || sqlerrm || '] ', '[user_mfa_opt_in_regression.sql:70 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.set_my_mfa_enabled(true);
  if not coalesce((v_j->>'enabled')::boolean, false) or not coalesce((v_j->>'changed')::boolean, false) then fails := fails || coalesce('[O2 not enabled: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:74 failure (message had a NULL part)]'); end if;
  v_j := public.set_my_mfa_enabled(true);
  if coalesce((v_j->>'changed')::boolean, true) then fails := fails || coalesce('[O2b no-op reported as change] ', '[user_mfa_opt_in_regression.sql:76 failure (message had a NULL part)]'); end if;
  v_j := public.my_mfa_status();
  if coalesce((v_j->>'step_up_required')::boolean, true) then fails := fails || coalesce('[O3 AAL2 session told to step up] ', '[user_mfa_opt_in_regression.sql:78 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if not coalesce((v_j->>'enabled')::boolean, false) or not coalesce((v_j->>'step_up_required')::boolean, false) then
    fails := fails || coalesce('[O4 opted-in user not stepped up at aal1: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:82 failure (message had a NULL part)]');
  end if;

  -- O5 no verified factor → cannot opt in
  perform set_config('request.jwt.claims', json_build_object('sub', v_nofac, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.set_my_mfa_enabled(true);
    fails := fails || coalesce('[O5 opted in without a factor] ', '[user_mfa_opt_in_regression.sql:89 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'no_verified_factor' then fails := fails || coalesce('[O5 unexpected: ' || sqlerrm || '] ', '[user_mfa_opt_in_regression.sql:90 failure (message had a NULL part)]'); end if; end;

  -- O6 turning off needs AAL2, then clears the step-up
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.set_my_mfa_enabled(false);
    fails := fails || coalesce('[O6 turned off at aal1] ', '[user_mfa_opt_in_regression.sql:96 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || coalesce('[O6 unexpected: ' || sqlerrm || '] ', '[user_mfa_opt_in_regression.sql:97 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.set_my_mfa_enabled(false);
  if coalesce((v_j->>'enabled')::boolean, true) or not coalesce((v_j->>'changed')::boolean, false) then fails := fails || coalesce('[O6b not disabled: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:100 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if coalesce((v_j->>'step_up_required')::boolean, true) then fails := fails || coalesce('[O6c still stepped up after turning off] ', '[user_mfa_opt_in_regression.sql:103 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- R: RLS on the table
  -- ============================================================================================
  select count(*) into v_n from public.user_mfa_settings;
  if v_n <> 1 then fails := fails || coalesce('[R1 worker sees ' || v_n || ' rows (expected own only)] ', '[user_mfa_opt_in_regression.sql:109 failure (message had a NULL part)]'); end if;
  begin
    insert into public.user_mfa_settings (user_id, enabled) values (v_nofac, true);
    fails := fails || coalesce('[R2 direct insert allowed] ', '[user_mfa_opt_in_regression.sql:112 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.user_mfa_settings set enabled = true where user_id = v_w;
    fails := fails || coalesce('[R3 direct update allowed] ', '[user_mfa_opt_in_regression.sql:116 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ============================================================================================
  -- P: organisation policy applies regardless of the opt-in
  -- ============================================================================================
  perform set_config('role', 'postgres', true); reset role;
  update public.tenants set mfa_policy = 'everyone' where id = v_a;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if coalesce((v_j->>'enabled')::boolean, true) or not coalesce((v_j->>'org_requires')::boolean, false) or not coalesce((v_j->>'step_up_required')::boolean, false) then
    fails := fails || coalesce('[P1 org policy not applied without opt-in: ' || v_j::text || '] ', '[user_mfa_opt_in_regression.sql:128 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_nofac, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if not coalesce((v_j->>'step_up_required')::boolean, false) then fails := fails || coalesce('[P2 org policy: user without a factor not sent to set up] ', '[user_mfa_opt_in_regression.sql:132 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.set_my_mfa_enabled(true);
  begin
    perform public.set_my_mfa_enabled(false);
    fails := fails || coalesce('[P3 turned off although the organisation requires MFA] ', '[user_mfa_opt_in_regression.sql:137 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'mfa_required_by_organisation' then fails := fails || coalesce('[P3 unexpected: ' || sqlerrm || '] ', '[user_mfa_opt_in_regression.sql:138 failure (message had a NULL part)]'); end if; end;

  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and user_id = v_w and action in ('user_mfa_enabled', 'user_mfa_disabled');
  if v_n <> 2 then fails := fails || coalesce('[O7 audit rows for worker on/off: ' || v_n || '] ', '[user_mfa_opt_in_regression.sql:142 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_mfa_settings where user_id = v_padmin) then fails := fails || coalesce('[L3 platform admin backfilled] ', '[user_mfa_opt_in_regression.sql:143 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('my_mfa_status','set_my_mfa_enabled','_mfa_org_requires','_mfa_has_verified_factor')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n > 0 then fails := fails || coalesce('[V1 search_path not pinned on ' || v_n || '] ', '[user_mfa_opt_in_regression.sql:152 failure (message had a NULL part)]'); end if;
  if (select provolatile from pg_proc where oid = 'public.set_my_mfa_enabled(boolean)'::regprocedure) <> 'v' then
    fails := fails || coalesce('[V2 writer not VOLATILE] ', '[user_mfa_opt_in_regression.sql:154 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.user_mfa_settings'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[V3 no auditor write block] ', '[user_mfa_opt_in_regression.sql:157 failure (message had a NULL part)]');
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.user_mfa_settings'::regclass) then fails := fails || coalesce('[V4 RLS off] ', '[user_mfa_opt_in_regression.sql:159 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.my_mfa_status()', 'execute')
     or has_function_privilege('anon', 'public.set_my_mfa_enabled(boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._mfa_org_requires(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._mfa_has_verified_factor(uuid)', 'execute') then
    fails := fails || coalesce('[V5 execute granted too widely] ', '[user_mfa_opt_in_regression.sql:164 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'FAIL user_mfa_opt_in: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'PASS user_mfa_opt_in_regression';
end $$;

rollback;
