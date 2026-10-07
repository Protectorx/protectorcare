-- Plan-manager email intake admin card (20261002060200). CI, rolled back.
--   N  nothing is seeded: no domain, intake off (the inbound domain is an open owner decision).
--   P  PRTCAS operators (platform admins; company admins of the umbrella tenant) read and change it;
--      another organisation's company admin, a manager and an auditor cannot.
--   V  intake cannot go on without a domain; malformed domains are refused; changes are audit-logged.
--   H  hygiene: definer search_path pinned, writer VOLATILE.
\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_umb uuid; v_t uuid;
  v_pa uuid := gen_random_uuid(); v_umb_admin uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_j jsonb; v_n int; v_s text;
begin
  select count(*) into v_n from public.platform_inbound_email;
  if v_n <> 0 then fails := fails || '[N1 a platform inbound email row is seeded] '; end if;

  insert into public.tenants (name, slug, plan, is_platform) values ('PIE umbrella', 'pie-u-' || substr(md5(random()::text),1,8), 'business', true) returning id into v_umb;
  insert into public.tenants (name, slug, plan) values ('PIE org', 'pie-o-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pie-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_pa, v_umb_admin, v_admin, v_mgr, v_aud]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_pa, v_umb, 'PIE Platform'), (v_umb_admin, v_umb, 'PIE Umbrella Admin'), (v_admin, v_t, 'PIE Org Admin'),
         (v_mgr, v_umb, 'PIE Manager'), (v_aud, v_umb, 'PIE Auditor')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_pa, 'platform_admin'), (v_umb_admin, 'company_admin'), (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_aud, 'auditor')
  on conflict do nothing;

  perform set_config('role', 'authenticated', true);
  -- P: refused for non-operators
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin perform public.get_platform_inbound_email(); fails := fails || '[P1 an org admin read the switch] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[P1 unexpected: ' || sqlerrm || '] '; end if; end;
  begin perform public.set_platform_inbound_email('in.example.test', false); fails := fails || '[P2 an org admin set the switch] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[P2 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.set_platform_inbound_email('in.example.test', false); fails := fails || '[P3 an umbrella manager set the switch] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[P3 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.set_platform_inbound_email('in.example.test', false); fails := fails || '[P4 an auditor set the switch] ';
  exception when others then if sqlerrm not in ('read_only', 'not_authorised') then fails := fails || '[P4 unexpected: ' || sqlerrm || '] '; end if; end;

  -- P/N: an umbrella company admin reads the empty state and saves a domain
  perform set_config('request.jwt.claims', json_build_object('sub', v_umb_admin, 'role', 'authenticated')::text, true);
  v_j := public.get_platform_inbound_email();
  if (v_j->>'configured')::boolean or (v_j->>'enabled')::boolean or v_j->>'domain' is not null then fails := fails || '[N2 not empty: ' || v_j::text || '] '; end if;
  -- V
  begin perform public.set_platform_inbound_email(null, true); fails := fails || '[V1 switched on without a domain] ';
  exception when others then if sqlerrm <> 'domain_required' then fails := fails || '[V1 unexpected: ' || sqlerrm || '] '; end if; end;
  begin perform public.set_platform_inbound_email('https://x.example', false); fails := fails || '[V2 a URL was accepted] ';
  exception when others then if sqlerrm <> 'invalid_domain' then fails := fails || '[V2 unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.set_platform_inbound_email(' In.Example.Test ', false);
  v_j := public.get_platform_inbound_email();
  if v_j->>'domain' <> 'in.example.test' or (v_j->>'enabled')::boolean or v_j->>'updated_by_name' <> 'PIE Umbrella Admin' then
    fails := fails || '[P5 saved state wrong: ' || v_j::text || '] '; end if;
  -- platform admin switches it on
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  perform public.set_platform_inbound_email('in.example.test', true);
  if not (public.get_platform_inbound_email()->>'enabled')::boolean then fails := fails || '[P6 platform admin could not switch on] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.audit_logs where action = 'platform_inbound_email_changed' and user_id in (v_umb_admin, v_pa);
  if v_n <> 2 then fails := fails || format('[V3 expected 2 audit rows, got %s] ', v_n); end if;

  -- H
  select string_agg(p.oid::regprocedure::text, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('set_platform_inbound_email', 'get_platform_inbound_email')
     and (not p.prosecdef or not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'));
  if v_s is not null then fails := fails || '[H1 definer/search_path: ' || v_s || '] '; end if;
  if (select provolatile from pg_proc where oid = 'public.set_platform_inbound_email(text, boolean)'::regprocedure) <> 'v' then
    fails := fails || '[H2 writer not VOLATILE] '; end if;
  if has_function_privilege('anon', 'public.get_platform_inbound_email()', 'execute') then fails := fails || '[H3 anon can read] '; end if;

  if fails <> '' then raise exception 'PM INBOUND EMAIL ADMIN REGRESSION FAILED: %', fails; end if;
  raise notice 'pm inbound email admin regression: all checks passed';
end $$;

rollback;
