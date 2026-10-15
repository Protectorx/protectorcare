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
  if (v_j->>'enabled')::boolean or not (v_j->>'has_verified_factor')::boolean or (v_j->>'step_up_required')::boolean then
    fails := fails || '[L1 legacy company admin stepped up / wrong state: ' || v_j::text || '] ';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if (v_j->>'step_up_required')::boolean or (v_j->>'org_requires')::boolean then
    fails := fails || '[L2 platform admin forced: ' || v_j::text || '] ';
  end if;

  -- ============================================================================================
  -- O: opting in and out
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.set_my_mfa_enabled(true);
    fails := fails || '[O1 opted in at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[O1 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.set_my_mfa_enabled(null);
    fails := fails || '[O1b null accepted] ';
  exception when others then if sqlerrm <> 'invalid' then fails := fails || '[O1b unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.set_my_mfa_enabled(true);
  if not (v_j->>'enabled')::boolean or not (v_j->>'changed')::boolean then fails := fails || '[O2 not enabled: ' || v_j::text || '] '; end if;
  v_j := public.set_my_mfa_enabled(true);
  if (v_j->>'changed')::boolean then fails := fails || '[O2b no-op reported as change] '; end if;
  v_j := public.my_mfa_status();
  if (v_j->>'step_up_required')::boolean then fails := fails || '[O3 AAL2 session told to step up] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if not (v_j->>'enabled')::boolean or not (v_j->>'step_up_required')::boolean then
    fails := fails || '[O4 opted-in user not stepped up at aal1: ' || v_j::text || '] ';
  end if;

  -- O5 no verified factor → cannot opt in
  perform set_config('request.jwt.claims', json_build_object('sub', v_nofac, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.set_my_mfa_enabled(true);
    fails := fails || '[O5 opted in without a factor] ';
  exception when others then if sqlerrm <> 'no_verified_factor' then fails := fails || '[O5 unexpected: ' || sqlerrm || '] '; end if; end;

  -- O6 turning off needs AAL2, then clears the step-up
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.set_my_mfa_enabled(false);
    fails := fails || '[O6 turned off at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[O6 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.set_my_mfa_enabled(false);
  if (v_j->>'enabled')::boolean or not (v_j->>'changed')::boolean then fails := fails || '[O6b not disabled: ' || v_j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if (v_j->>'step_up_required')::boolean then fails := fails || '[O6c still stepped up after turning off] '; end if;

  -- ============================================================================================
  -- R: RLS on the table
  -- ============================================================================================
  select count(*) into v_n from public.user_mfa_settings;
  if v_n <> 1 then fails := fails || '[R1 worker sees ' || v_n || ' rows (expected own only)] '; end if;
  begin
    insert into public.user_mfa_settings (user_id, enabled) values (v_nofac, true);
    fails := fails || '[R2 direct insert allowed] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.user_mfa_settings set enabled = true where user_id = v_w;
    fails := fails || '[R3 direct update allowed] ';
  exception when insufficient_privilege then null; end;

  -- ============================================================================================
  -- P: organisation policy applies regardless of the opt-in
  -- ============================================================================================
  perform set_config('role', 'postgres', true); reset role;
  update public.tenants set mfa_policy = 'everyone' where id = v_a;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if (v_j->>'enabled')::boolean or not (v_j->>'org_requires')::boolean or not (v_j->>'step_up_required')::boolean then
    fails := fails || '[P1 org policy not applied without opt-in: ' || v_j::text || '] ';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_nofac, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  v_j := public.my_mfa_status();
  if not (v_j->>'step_up_required')::boolean then fails := fails || '[P2 org policy: user without a factor not sent to set up] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.set_my_mfa_enabled(true);
  begin
    perform public.set_my_mfa_enabled(false);
    fails := fails || '[P3 turned off although the organisation requires MFA] ';
  exception when others then if sqlerrm <> 'mfa_required_by_organisation' then fails := fails || '[P3 unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and user_id = v_w and action in ('user_mfa_enabled', 'user_mfa_disabled');
  if v_n <> 2 then fails := fails || '[O7 audit rows for worker on/off: ' || v_n || '] '; end if;
  if exists (select 1 from public.user_mfa_settings where user_id = v_padmin) then fails := fails || '[L3 platform admin backfilled] '; end if;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('my_mfa_status','set_my_mfa_enabled','_mfa_org_requires','_mfa_has_verified_factor')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n > 0 then fails := fails || '[V1 search_path not pinned on ' || v_n || '] '; end if;
  if (select provolatile from pg_proc where oid = 'public.set_my_mfa_enabled(boolean)'::regprocedure) <> 'v' then
    fails := fails || '[V2 writer not VOLATILE] ';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.user_mfa_settings'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || '[V3 no auditor write block] ';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.user_mfa_settings'::regclass) then fails := fails || '[V4 RLS off] '; end if;
  if has_function_privilege('anon', 'public.my_mfa_status()', 'execute')
     or has_function_privilege('anon', 'public.set_my_mfa_enabled(boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._mfa_org_requires(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._mfa_has_verified_factor(uuid)', 'execute') then
    fails := fails || '[V5 execute granted too widely] ';
  end if;

  if fails <> '' then raise exception 'FAIL user_mfa_opt_in: %', fails; end if;
  raise notice 'PASS user_mfa_opt_in_regression';
end $$;

rollback;
