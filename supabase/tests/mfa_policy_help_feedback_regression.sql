-- Optional MFA + organisation MFA policy, and help guide feedback (20261001020000).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   M  tenants.mfa_policy defaults to 'off'; only set_tenant_mfa_policy() changes it; it needs a
--      company admin (or platform admin) on an AAL2 session; managers / workers are refused; bad
--      values refused; the change is audited; a direct UPDATE of the column through the tenant RLS
--      path is blocked while ordinary settings updates still work
--   F  help feedback: one vote per user per guide version (re-voting updates it), the question is
--      redacted server-side, auditors are refused, nobody reads or writes the table directly,
--      the summary is PRTCAS-operator only
--   V  hygiene: SECURITY DEFINER functions pin search_path; writers are VOLATILE; auditor write block
--      on the new table; anon cannot execute the RPCs

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_plat uuid;
  v_admin uuid; v_mgr uuid; v_w uuid; v_aud uuid; v_padmin uuid;
  v_j jsonb; v_n int; v_s text; v_b2 boolean;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('MFA A', 'mfa-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('MFA B', 'mfa-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_b;
  insert into public.tenants (name, slug, plan, is_platform) values ('MFA Platform', 'mfa-p-' || substr(md5(random()::text),1,8), 'enterprise', true) returning id into v_plat;

  v_admin := gen_random_uuid(); v_mgr := gen_random_uuid(); v_w := gen_random_uuid(); v_aud := gen_random_uuid(); v_padmin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'mfa-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_w, v_aud, v_padmin]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'MFA Admin'), (v_mgr, v_a, 'MFA Manager'), (v_w, v_a, 'MFA Worker'), (v_aud, v_a, 'MFA Auditor'), (v_padmin, v_plat, 'MFA Platform Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_w, 'employee'), (v_aud, 'auditor'), (v_padmin, 'platform_admin')
  on conflict do nothing;

  -- ============================================================================================
  -- M: organisation MFA policy
  -- ============================================================================================
  select mfa_policy into v_s from public.tenants where id = v_a;
  if v_s is distinct from 'off' then fails := fails || '[M1 default is not off: ' || coalesce(v_s,'null') || '] '; end if;

  -- M2 company admin on a password-only (AAL1) session is refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin
    perform public.set_tenant_mfa_policy('everyone');
    fails := fails || '[M2 changed at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[M2 unexpected: ' || sqlerrm || '] '; end if; end;

  -- M3 direct column write through the tenant RLS path is blocked; other settings still save
  begin
    update public.tenants set mfa_policy = 'everyone' where id = v_a;
    fails := fails || '[M3 direct update of mfa_policy allowed] ';
  exception when others then if sqlerrm not like 'mfa_policy_change_forbidden%' then fails := fails || '[M3 unexpected: ' || sqlerrm || '] '; end if; end;
  update public.tenants set name = 'MFA A renamed' where id = v_a;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[M3b ordinary settings update no longer works (' || v_n || ' rows)] '; end if;

  -- M4 company admin on an AAL2 session sets it, audited
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_j := public.set_tenant_mfa_policy('admins');
  if (v_j->>'changed')::boolean is not true or v_j->>'mfa_policy' <> 'admins' then fails := fails || '[M4 not changed: ' || v_j::text || '] '; end if;
  begin
    perform public.set_tenant_mfa_policy('sometimes');
    fails := fails || '[M4b invalid policy accepted] ';
  exception when others then if sqlerrm <> 'invalid_policy' then fails := fails || '[M4b unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.set_tenant_mfa_policy('admins');
  if (v_j->>'changed')::boolean then fails := fails || '[M4c no-op reported as a change] '; end if;

  -- M5 managers and workers cannot change it even at AAL2
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.set_tenant_mfa_policy('off');
    fails := fails || '[M5 manager changed policy] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[M5 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.set_tenant_mfa_policy('off');
    fails := fails || '[M5b worker changed policy] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[M5b unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('role', 'postgres', true); reset role;
  select mfa_policy into v_s from public.tenants where id = v_a;
  if v_s <> 'admins' then fails := fails || '[M6 policy not stored: ' || v_s || '] '; end if;
  select mfa_policy into v_s from public.tenants where id = v_b;
  if v_s <> 'off' then fails := fails || '[M6b other tenant changed] '; end if;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and action = 'tenant_mfa_policy_changed'
    and old_data->>'mfa_policy' = 'off' and new_data->>'mfa_policy' = 'admins' and user_id = v_admin;
  if v_n <> 1 then fails := fails || '[M7 audit rows: ' || v_n || '] '; end if;
  -- M8 a direct database session with no SET ROLE (a migration, the SQL editor) can still set it
  begin
    update public.tenants set mfa_policy = 'everyone' where id = v_b;
    select mfa_policy into v_s from public.tenants where id = v_b;
    if v_s <> 'everyone' then fails := fails || '[M8 owner update not stored] '; end if;
  exception when others then fails := fails || '[M8 owner session blocked: ' || sqlerrm || '] '; end;

  -- ============================================================================================
  -- F: help guide feedback
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform public.submit_help_guide_feedback('add-prices', 1, 1, false, 'desktop', 'prices for jane@example.com ph 0412 345 678');
  perform public.submit_help_guide_feedback('add-prices', 1, 1, true, 'desktop', null);
  begin
    perform public.submit_help_guide_feedback('Bad Id!', 1, 1, true, 'desktop', null);
    fails := fails || '[F1 bad guide id accepted] ';
  exception when others then null; end;
  begin
    perform count(*) from public.help_guide_feedback;
    fails := fails || '[F2 direct select allowed] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.help_guide_feedback (user_id, guide_id, guide_version, library_version, helpful) values (v_w, 'x-y', 1, 1, true);
    fails := fails || '[F2b direct insert allowed] ';
  exception when insufficient_privilege then null; end;
  begin
    perform public.help_guide_feedback_summary();
    fails := fails || '[F3 worker read the summary] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[F3 unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_help_guide_feedback('add-prices', 1, 1, true, 'desktop', null);
    fails := fails || '[F4 auditor left feedback] ';
  exception when others then if sqlerrm not like 'auditor_read_only%' then fails := fails || '[F4 unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  v_j := public.help_guide_feedback_summary();
  if not exists (select 1 from jsonb_array_elements(v_j) e where e->>'guide_id' = 'add-prices' and (e->>'helpful')::int >= 1) then
    fails := fails || '[F5 summary missing the vote: ' || v_j::text || '] ';
  end if;

  perform set_config('role', 'postgres', true); reset role;
  select count(*), bool_and(helpful), max(query) into v_n, v_b2, v_s from public.help_guide_feedback where user_id = v_w and guide_id = 'add-prices';
  if v_n <> 1 then fails := fails || '[F6 one vote per guide version, got ' || v_n || '] '; end if;
  if v_b2 is not true then fails := fails || '[F6b re-vote did not update] '; end if;
  if v_s is null or v_s like '%jane@%' or v_s like '%0412%' then fails := fails || '[F7 query not redacted / kept: ' || coalesce(v_s,'null') || '] '; end if;
  if (select tenant_id from public.help_guide_feedback where user_id = v_w limit 1) is distinct from v_a then fails := fails || '[F8 tenant not recorded] '; end if;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('set_tenant_mfa_policy','submit_help_guide_feedback','help_guide_feedback_summary','tg_tenants_guard_mfa_policy')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n > 0 then fails := fails || '[V1 search_path not pinned on ' || v_n || '] '; end if;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('set_tenant_mfa_policy','submit_help_guide_feedback') and p.provolatile <> 'v';
  if v_n > 0 then fails := fails || '[V2 writer not VOLATILE] '; end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.help_guide_feedback'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || '[V3 no auditor write block] ';
  end if;
  if has_function_privilege('anon', 'public.set_tenant_mfa_policy(text)', 'execute')
     or has_function_privilege('anon', 'public.submit_help_guide_feedback(text,integer,integer,boolean,text,text)', 'execute')
     or has_function_privilege('anon', 'public.help_guide_feedback_summary()', 'execute') then
    fails := fails || '[V4 anon can execute] ';
  end if;

  if fails <> '' then raise exception 'FAIL mfa_policy_help_feedback: %', fails; end if;
  raise notice 'PASS mfa_policy_help_feedback_regression';
end $$;

rollback;
