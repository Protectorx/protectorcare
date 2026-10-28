-- PRTCAS support operators by sign-up (20261029100000_platform_operator_claim). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins:
--   C1 any other ABN is not a claim (atomic-onboard creates a new organisation as before)
--   C2 PRTCAS's ABN alone proves nothing: an unconfirmed email, another domain, or another address at the
--      PRTCAS domain is refused, and none of them gets a role or an organisation
--   C3 support@prtcas.com.au, confirmed, joins PRTCAS as company_admin (ABN typed with spaces), becomes a
--      PRTCAS operator, and the claim is audit-logged
--   C4 a login that already belongs somewhere is never re-homed, and a second claim is refused
--   C5 only the service role runs the claim; nobody reads the operator list

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_other uuid;
  v_unconf uuid := gen_random_uuid(); v_outside uuid := gen_random_uuid(); v_staff uuid := gen_random_uuid();
  v_support uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_j jsonb; v_tag text := substr(md5(random()::text), 1, 8);
  fails text := '';
begin
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || v_tag, 'enterprise', true) returning id into v_plat;
  end if;
  update public.tenants set abn = '67679017488' where id = v_plat;
  insert into public.tenants (name, slug, plan) values ('POC Other', 'poc-' || v_tag, 'starter') returning id into v_other;
  -- A real support@ login may exist in this database already; the test uses its own.
  delete from public.platform_operator_emails where email = 'support@prtcas.com.au';
  insert into public.platform_operator_emails (email) values ('support-' || v_tag || '@prtcas.com.au');

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_unconf, 'support-' || v_tag || '-x@prtcas.com.au', crypt('x', gen_salt('bf')), null, '{}', '{}', 'authenticated', 'authenticated'),
         (v_outside, 'poc-' || v_tag || '@example.test', crypt('x', gen_salt('bf')), now(), '{}', '{}', 'authenticated', 'authenticated'),
         (v_staff, 'staff-' || v_tag || '@prtcas.com.au', crypt('x', gen_salt('bf')), now(), '{}', '{}', 'authenticated', 'authenticated'),
         (v_support, 'Support-' || v_tag || '@PRTCAS.com.au', crypt('x', gen_salt('bf')), now(), '{}', '{}', 'authenticated', 'authenticated'),
         (v_admin, 'poc-admin-' || v_tag || '@example.test', crypt('x', gen_salt('bf')), now(), '{}', '{}', 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_other, 'POC Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin') on conflict do nothing;

  -- C1
  v_j := public.svc_platform_claim(v_support, '51 824 753 556');
  if v_j->>'claim' <> 'not_platform' then fails := fails || '[C1 another ABN: ' || v_j::text || '] '; end if;
  v_j := public.svc_platform_claim(v_support, null);
  if v_j->>'claim' <> 'not_platform' then fails := fails || '[C1 no ABN: ' || v_j::text || '] '; end if;

  -- C2
  v_j := public.svc_platform_claim(v_unconf, '67679017488');
  if v_j->>'reason' is distinct from 'email_not_confirmed' then fails := fails || '[C2 unconfirmed: ' || v_j::text || '] '; end if;
  v_j := public.svc_platform_claim(v_outside, '67679017488');
  if v_j->>'reason' is distinct from 'not_prtcas_email' then fails := fails || '[C2 other domain: ' || v_j::text || '] '; end if;
  v_j := public.svc_platform_claim(v_staff, '67679017488');
  if v_j->>'reason' is distinct from 'invite_required' then fails := fails || '[C2 other PRTCAS address: ' || v_j::text || '] '; end if;
  if exists (select 1 from public.user_roles where user_id in (v_unconf, v_outside, v_staff))
     or exists (select 1 from public.profiles where id in (v_unconf, v_outside, v_staff) and tenant_id is not null) then
    fails := fails || '[C2 a refused claim got a role or an organisation] ';
  end if;

  -- C3 (email case and ABN spacing don't matter)
  v_j := public.svc_platform_claim(v_support, '67 679 017 488', 'PRTCAS Support');
  if v_j->>'claim' <> 'joined' or (v_j->>'tenant_id')::uuid <> v_plat then fails := fails || '[C3 support claim: ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.profiles where id = v_support and tenant_id = v_plat and full_name = 'PRTCAS Support') then
    fails := fails || '[C3 profile not in PRTCAS] ';
  end if;
  if not public.is_prtcas_operator(v_support) then fails := fails || '[C3 not a PRTCAS operator] '; end if;
  if not exists (select 1 from public._prtcas_operator_ids() u where u = v_support) then fails := fails || '[C3 not in the operator list] '; end if;
  if not exists (select 1 from public.audit_logs where user_id = v_support and action = 'platform_operator_claimed') then
    fails := fails || '[C3 claim not audit-logged] ';
  end if;

  -- C4
  v_j := public.svc_platform_claim(v_support, '67679017488');
  if v_j->>'reason' is distinct from 'already_member' then fails := fails || '[C4 second claim: ' || v_j::text || '] '; end if;
  insert into public.platform_operator_emails (email) values ('poc-admin-' || v_tag || '@example.test');
  v_j := public.svc_platform_claim(v_admin, '67679017488');
  if v_j->>'reason' is distinct from 'already_member' then fails := fails || '[C4 re-homed an existing admin: ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.profiles where id = v_admin and tenant_id = v_other) then fails := fails || '[C4 existing admin moved] '; end if;

  -- C5
  if has_function_privilege('anon', 'public.svc_platform_claim(uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.svc_platform_claim(uuid,text,text)', 'execute')
     or not has_function_privilege('service_role', 'public.svc_platform_claim(uuid,text,text)', 'execute') then
    fails := fails || '[C5 claim executable by the wrong role] ';
  end if;
  if has_table_privilege('anon', 'public.platform_operator_emails', 'select')
     or has_table_privilege('authenticated', 'public.platform_operator_emails', 'select')
     or has_table_privilege('authenticated', 'public.platform_operator_emails', 'insert') then
    fails := fails || '[C5 operator list readable or writable by clients] ';
  end if;

  if fails <> '' then raise exception 'platform operator claim regression FAILED: %', fails; end if;
  raise notice 'platform operator claim regression: PASS (C1-C5)';
end $$;

rollback;
