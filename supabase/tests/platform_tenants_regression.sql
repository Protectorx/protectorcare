-- Platform admins see every organisation, and set any organisation's plan (20261225094900_platform_list_tenants,
-- board task Q06). Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   P1  a platform admin lists every organisation not being deleted (their own and others), with exactly the columns
--       Admin > Tenants shows, and whether each one's plan follows a Stripe subscription (a platform-billing row with
--       a Stripe id, live or cancelled; not a card-less trial, not a customer-contract row; the subscriptions guard
--       makes any row with a Stripe id a platform-billing row)
--   P2  nobody else may list them or set a plan: a company admin, a manager, an auditor login, a platform admin who is
--       also an auditor account, a company admin of the platform organisation, a signed-out caller
--   P3  platform_set_tenant_plan: sets another organisation's plan and audits it (operator, old and new plan); the
--       same plan again changes and records nothing; refused for an organisation whose plan follows Stripe (live or
--       cancelled subscription), one being deleted, a plan that does not exist, an unknown id; allowed for a card-less
--       trial and an organisation with only a customer-contract row; the old set_tenant_plan is not callable from a
--       browser login
--   P4  hygiene: security definer with a pinned search_path; authenticated may call the two platform functions, anon
--       may not; the Stripe helper is callable by neither; the tenants read policy is still own-organisation only;
--       platform_plan_set is a server-only audit action

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tb uuid; v_tc uuid; v_ts uuid; v_tx uuid; v_tp uuid; v_tt uuid; v_tn uuid;
  v_plat uuid; v_admin uuid; v_mgr uuid; v_aud uuid; v_platq uuid; v_padmin uuid;
  r record; v_row record; v_err text; v_txt text; v_res jsonb; n int; v_total int; v_audits int;
  v_seen uuid[]; v_plans text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PT Home', 'pt-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('PT Elsewhere', 'pte-' || substr(md5(random()::text), 1, 8), 'free') returning id into v_tb;
  insert into public.tenants (name, slug, plan, org_status) values ('PT Leaving', 'ptl-' || substr(md5(random()::text), 1, 8), 'starter', 'pending_deletion') returning id into v_tc;
  insert into public.tenants (name, slug, plan) values ('PT Stripe', 'pts-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_ts;
  insert into public.tenants (name, slug, plan) values ('PT Cancelled', 'ptx-' || substr(md5(random()::text), 1, 8), 'free') returning id into v_tx;
  insert into public.tenants (name, slug, plan) values ('PT Trial', 'ptt-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_tt;
  insert into public.tenants (name, slug, plan) values ('PT Own Stripe', 'ptn-' || substr(md5(random()::text), 1, 8), 'free') returning id into v_tn;
  select id into v_tp from public.tenants where is_platform limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PT Platform Org', 'ptp-' || substr(md5(random()::text), 1, 8), 'enterprise', true) returning id into v_tp;
  end if;
  insert into public.subscriptions (tenant_id, is_platform_billing, stripe_subscription_id, status)
  values (v_ts, true, 'sub_pt_live_' || substr(md5(random()::text), 1, 8), 'active'),
         (v_tx, true, 'sub_pt_gone_' || substr(md5(random()::text), 1, 8), 'canceled'),
         (v_tt, true, null, 'trialing'),
         (v_tn, false, null, 'active');

  v_plat := gen_random_uuid(); v_admin := gen_random_uuid(); v_mgr := gen_random_uuid(); v_aud := gen_random_uuid();
  v_platq := gen_random_uuid(); v_padmin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pt-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_plat, v_admin, v_mgr, v_aud, v_platq, v_padmin]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_plat, v_t, 'PT Platform'), (v_admin, v_tb, 'PT Admin'), (v_mgr, v_tb, 'PT Manager'), (v_aud, v_tb, 'PT Auditor'),
         (v_platq, v_t, 'PT Platform Auditor'), (v_padmin, v_tp, 'PT Platform Org Admin')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_plat, 'platform_admin'), (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_aud, 'auditor'),
         (v_platq, 'platform_admin'), (v_padmin, 'company_admin')
  on conflict do nothing;
  -- A platform admin login later marked as an auditor account (the role trigger stops the reverse order).
  insert into public.auditor_accounts (user_id, source) values (v_platq, 'auditor_assignment') on conflict do nothing;

  -- ---- P1 a platform admin lists every organisation not being deleted ---------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select array_agg(l.id), count(*) into v_seen, v_total from public.platform_list_tenants() l;
  select * into v_row from public.platform_list_tenants() l where l.id = v_tb;
  select string_agg(l.plan, ',' order by l.name) into v_plans from public.platform_list_tenants() l where l.id in (v_t, v_tb, v_ts);
  select string_agg(l.id::text || '=' || l.stripe_billed::text, ',' order by l.name) into v_txt
    from public.platform_list_tenants() l where l.id in (v_tb, v_ts, v_tx, v_tt, v_tn);
  perform set_config('role', 'postgres', true); reset role;
  if not (array[v_t, v_tb, v_ts, v_tx, v_tp, v_tt, v_tn] <@ v_seen) or v_tc = any (v_seen)
     or (select count(*) from public.tenants where coalesce(org_status, 'active') <> 'pending_deletion') is distinct from v_total::bigint then
    fails := fails || coalesce(format('[P1a the list is not every organisation not being deleted (%s rows)] ', v_total), '[P1a failure (message had a NULL part)]');
  end if;
  if (v_row.name, v_row.plan, v_row.is_active, v_row.is_platform, v_row.org_status) is distinct from ('PT Elsewhere'::text, 'free'::text, true, false, 'active'::text)
     or v_row.slug not like 'pte-%' then
    fails := fails || coalesce('[P1b another organisation''s row: ' || coalesce(v_row::text, '(none)') || '] ', '[P1b failure (message had a NULL part)]');
  end if;
  -- ordered by name: PT Elsewhere, PT Home, PT Stripe
  if v_plans is distinct from 'free,starter,business' then
    fails := fails || coalesce('[P1e the plans listed are not each organisation''s own: ' || v_plans || '] ', '[P1e plans missing]');
  end if;
  -- ordered by name: PT Cancelled, PT Elsewhere, PT Own Stripe, PT Stripe, PT Trial
  if v_txt is distinct from format('%s=true,%s=false,%s=false,%s=true,%s=false', v_tx, v_tb, v_tn, v_ts, v_tt) then
    fails := fails || coalesce('[P1c Stripe-billed flags: ' || v_txt || '] ', '[P1c Stripe-billed flags missing]');
  end if;
  if pg_get_function_result('public.platform_list_tenants()'::regprocedure) is distinct from
     'TABLE(id uuid, name text, slug text, plan text, is_active boolean, is_platform boolean, org_status text, created_at timestamp with time zone, trial_ends_at timestamp with time zone, stripe_billed boolean)' then
    fails := fails || coalesce('[P1d the returned columns changed: ' || pg_get_function_result('public.platform_list_tenants()'::regprocedure) || '] ', '[P1d failure (message had a NULL part)]');
  end if;

  -- ---- P2 nobody else may list them or set a plan -----------------------------------------------------------------
  select count(*) into v_audits from public.audit_logs where action = 'platform_plan_set';
  perform set_config('role', 'authenticated', true);
  for r in
    select * from (values ('a company admin', v_admin), ('a manager', v_mgr), ('an auditor login', v_aud),
                          ('a platform admin who is an auditor account', v_platq),
                          ('a company admin of the platform organisation', v_padmin), ('a signed-out caller', null::uuid)) as t(what, caller)
  loop
    perform set_config('request.jwt.claims', case when r.caller is null then '' else json_build_object('sub', r.caller, 'role', 'authenticated')::text end, true);
    v_err := null;
    begin perform count(*) from public.platform_list_tenants(); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from 'not_authorised' then
      fails := fails || coalesce('[P2a listed by ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[P2a failure (message had a NULL part)]');
    end if;
    v_err := null;
    begin perform public.platform_set_tenant_plan(v_tb, 'enterprise'); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from 'not_authorised' then
      fails := fails || coalesce('[P2b plan set by ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[P2b failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if (select plan::text from public.tenants where id = v_tb) is distinct from 'free'
     or (select count(*) from public.audit_logs where action = 'platform_plan_set') is distinct from v_audits::bigint then
    fails := fails || coalesce('[P2c a refused caller changed a plan or left an audit row] ', '[P2c failure (message had a NULL part)]');
  end if;

  -- ---- P3 plan changes --------------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  v_res := public.platform_set_tenant_plan(v_tb, 'business');
  perform set_config('role', 'postgres', true); reset role;
  if v_res is distinct from jsonb_build_object('changed', true, 'old_plan', 'free', 'plan', 'business')
     or (select plan::text from public.tenants where id = v_tb) is distinct from 'business' then
    fails := fails || coalesce('[P3a a platform admin could not set another organisation''s plan: ' || coalesce(v_res::text, '(null)') || '] ', '[P3a failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.audit_logs a
   where a.tenant_id = v_tb and a.user_id = v_plat and a.action = 'platform_plan_set' and a.entity_type = 'tenants' and a.entity_id = v_tb
     and a.old_data = jsonb_build_object('plan', 'free') and a.new_data = jsonb_build_object('plan', 'business');
  if n is distinct from 1 then
    fails := fails || coalesce(format('[P3b the change is not audited once in that organisation''s log (%s)] ', n), '[P3b failure (message had a NULL part)]');
  end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  v_res := public.platform_set_tenant_plan(v_tb, 'business');
  perform set_config('role', 'postgres', true); reset role;
  if v_res is distinct from jsonb_build_object('changed', false, 'plan', 'business')
     or (select count(*) from public.audit_logs where tenant_id = v_tb and action = 'platform_plan_set') is distinct from 1::bigint then
    fails := fails || coalesce('[P3c the same plan again changed or recorded something: ' || coalesce(v_res::text, '(null)') || '] ', '[P3c failure (message had a NULL part)]');
  end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  for r in
    select * from (values ('a Stripe-billed organisation', v_ts, 'free', 'billed_through_stripe'),
                          ('an organisation whose Stripe subscription was cancelled', v_tx, 'enterprise', 'billed_through_stripe'),
                          ('an organisation being deleted', v_tc, 'business', 'pending_deletion'),
                          ('a plan that does not exist', v_tb, 'gold', 'invalid_plan'),
                          ('no plan', v_tb, null, 'invalid_plan'),
                          ('an unknown organisation', gen_random_uuid(), 'business', 'not_found')) as t(what, org, plan, want)
  loop
    v_err := null;
    begin perform public.platform_set_tenant_plan(r.org, r.plan); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from r.want then
      fails := fails || coalesce('[P3d ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[P3d failure (message had a NULL part)]');
    end if;
  end loop;
  perform public.platform_set_tenant_plan(v_tt, 'business');
  perform public.platform_set_tenant_plan(v_tn, 'business');
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if (select plan::text from public.tenants where id = v_ts) is distinct from 'business'
     or (select plan::text from public.tenants where id = v_tx) is distinct from 'free'
     or (select plan::text from public.tenants where id = v_tc) is distinct from 'starter' then
    fails := fails || coalesce('[P3e a refused change still changed a plan] ', '[P3e failure (message had a NULL part)]');
  end if;
  if (select string_agg(plan::text, ',' order by name) from public.tenants where id in (v_tt, v_tn)) is distinct from 'business,business' then
    fails := fails || coalesce('[P3f a card-less trial or an organisation with only a customer-contract row could not be set] ', '[P3f failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.set_tenant_plan(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.set_tenant_plan(uuid,text)', 'execute')
     or not has_function_privilege('service_role', 'public.set_tenant_plan(uuid,text)', 'execute') then
    fails := fails || coalesce('[P3g set_tenant_plan grants: browser logins may not call it, the service role may] ', '[P3g failure (message had a NULL part)]');
  end if;

  -- ---- P4 hygiene -------------------------------------------------------------------------------------------------
  for r in select * from (values ('public.platform_list_tenants()'), ('public.platform_set_tenant_plan(uuid,text)'), ('public._tenant_stripe_billed(uuid)')) as t(fn) loop
    if not exists (select 1 from pg_proc p where p.oid = r.fn::regprocedure and p.prosecdef
                    and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))
       or has_function_privilege('anon', r.fn, 'execute')
       or has_function_privilege('authenticated', r.fn, 'execute') is distinct from (r.fn <> 'public._tenant_stripe_billed(uuid)') then
      fails := fails || coalesce('[P4a function hygiene: ' || r.fn || '] ', '[P4a failure (message had a NULL part)]');
    end if;
  end loop;
  select string_agg(p.polname || ':' || pg_get_expr(p.polqual, p.polrelid), ' | ' order by p.polname) into v_txt
    from pg_policy p where p.polrelid = 'public.tenants'::regclass and p.polpermissive and p.polcmd in ('r', '*');
  if v_txt is distinct from 'Users can view their own tenant:(id = get_user_tenant_id(auth.uid()))' then
    fails := fails || coalesce('[P4b the tenants read policies changed: ' || coalesce(v_txt, '(none)') || '] ', '[P4b failure (message had a NULL part)]');
  end if;
  if not ('platform_plan_set' = any (public.audit_server_only_actions())) then
    fails := fails || coalesce('[P4c platform_plan_set is not a server-only audit action] ', '[P4c failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'platform_tenants_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'platform_tenants_regression PASS';
end $$;

rollback;
